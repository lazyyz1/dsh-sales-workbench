"""Stage local archive, material and manual-task changes for one human confirmation."""

import os
from datetime import date
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, ValidationError, model_validator

from attendance import (CellSave, LookupDay, Status, check_day, current_row, lookup_day, person,
                        require_attendance_manager, save_attendance_cell, today)
from employees import EmployeeDetails, verify_profile_permissions
from library import material_view
from local_store import (EMPLOYEE_COLUMNS, AccessDenied, MissingRecord, StaleRecord, Task, add_task_row,
                         change_file_void_state, complete_task_rows, delete_task_row, edit_task_row,
                         editable_file, employee_record, now_text, record_audit, reopen_task_row, require_task, task_rows,
                         update_employee)
from workbench import TaskFields, task_values


Operation = Literal['employee_edit', 'file_void', 'file_restore', 'task_add', 'task_edit', 'task_complete', 'task_reopen', 'task_delete']
Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150, pattern=r'^[^\x00-\x1f]+$')]
Value = Annotated[str, StringConstraints(strip_whitespace=True, max_length=240, pattern=r'^[^\x00-\x1f]*$')]
ChangeKey = Literal['value', 'reason', 'new_title', 'due_date', 'due_time']
REVISED_KEYS = {
    'employee_edit': ('value',), 'file_void': ('reason',), 'file_restore': (), 'task_add': ('new_title', 'due_date', 'due_time'),
    'task_edit': ('new_title', 'due_date', 'due_time'), 'task_complete': (), 'task_reopen': (), 'task_delete': (),
}
AttendanceOperation = Literal['attendance_add', 'attendance_edit', 'attendance_clear']
ATTENDANCE_OPERATIONS = frozenset(('attendance_add', 'attendance_edit', 'attendance_clear'))


class MaintenanceCommand(BaseModel):
    """Identify one existing record or describe one new manual task."""

    model_config = ConfigDict(extra='forbid')
    operation: Operation
    employee_number: Short | None = None
    title: Short | None = None
    field: Literal['workplace_seat', 'extension', 'job_level'] | None = None
    value: Value | None = None
    reason: Value | None = None
    new_title: Value | None = None
    due_date: Value | None = None
    due_time: Value | None = None

    @model_validator(mode='after')
    def check_intent(self):
        """Require the relevant selector and proposed values for this operation."""
        op = self.operation
        if op == 'employee_edit':
            if not self.employee_number or not self.field or self.value is None or self.title is not None:
                raise ValueError('请提供准确工号、可修改字段和新值')
        elif op == 'task_add':
            if not (self.new_title or self.title) or not self.due_date:
                raise ValueError('请填写新待办名称和截止日期')
        elif not self.title:
            raise ValueError('请提供资料或待办的准确名称')
        if op == 'file_void' and not self.reason:
            raise ValueError('请填写作废资料的原因')
        if op == 'task_edit' and all(getattr(self, key) is None for key in REVISED_KEYS[op]):
            raise ValueError('请提供需要修改的待办字段')
        allowed = {'operation', 'employee_number', 'title', *REVISED_KEYS[op]}
        if op == 'employee_edit':
            allowed.add('field')
        if self.model_fields_set - allowed:
            raise ValueError('请核对该操作允许使用的字段')
        return self


class MaintenanceRevision(BaseModel):
    """Revise the editable values of the already reviewed target."""

    model_config = ConfigDict(extra='forbid')
    changes: dict[ChangeKey, Value]


class AttendanceCommand(BaseModel):
    """Propose one attendance cell change for an exact employee and date."""

    model_config = ConfigDict(extra='forbid')
    operation: AttendanceOperation
    employee_number: Short
    work_date: LookupDay
    status: Status | None = None
    late: StrictBool | None = None
    early_leave: StrictBool | None = None

    @model_validator(mode='after')
    def check_intent(self):
        provided = self.model_fields_set & {'status', 'late', 'early_leave'}
        if self.operation == 'attendance_clear' and provided:
            raise ValueError('清除考勤仅需工号和日期')
        if self.operation == 'attendance_add' and self.status is None:
            raise ValueError('新增考勤需要指定状态')
        if self.operation == 'attendance_edit' and all(value is None for value in (self.status, self.late, self.early_leave)):
            raise ValueError('请指定要修改的考勤状态、迟到或早退标记')
        return self

    def on_absolute_date(self):
        """Pin a relative date to Singapore business time for all later reviews."""
        return self.model_copy(update={'work_date': lookup_day(self.work_date, today()).isoformat()})


ReviewCommand = Annotated[MaintenanceCommand | AttendanceCommand, Field(discriminator='operation')]


def maintenance_enabled():
    """Read the deployment opt-in for conversation maintenance."""
    setting = os.environ.get('HR_AI_MAINTENANCE', '0')
    if setting not in ('0', '1'):
        raise ValueError('HR_AI_MAINTENANCE must be 0 or 1')
    return setting == '1'


def employee_by_number(db, number):
    """Resolve an exact active employee number within the reviewed SQLite snapshot."""
    row = db.execute(f'SELECT {EMPLOYEE_COLUMNS} FROM employees WHERE number=? COLLATE NOCASE AND voided_at IS NULL', (number,)).fetchone()
    if row is None:
        raise HTTPException(422, '请提供有效员工档案的准确工号')
    return employee_record(row)


def show_change(key, before=None, after=None, edit=None):
    """Keep before and after values attached to the field they describe."""
    return {'key': key, 'before': before, 'after': after, 'edit': edit}


class Maintenance:
    """Reuse Workbench mutation and audit functions in the confirmation transaction."""

    def __init__(self, workbench):
        self.workbench = workbench

    def task_fields(self, db, command, actor, *, employee=None, current=None):
        """Validate a requested task with the same owner, date and time rules as the table."""
        source = {'title': command.new_title if command.new_title is not None else current.title if current else command.title,
                  'owner_id': current.owner_id if current else actor.id,
                  'employee_id': current.employee_id if current else employee.id if employee else None,
                  'due_date': command.due_date if command.due_date is not None else current.due_date if current else None,
                  'due_time': (command.due_time or None) if command.due_time is not None else current.due_time if current else None}
        try:
            fields = TaskFields.model_validate(source)
        except ValidationError as error:
            raise HTTPException(422, '请填写有效的待办名称、日期（YYYY-MM-DD）及时间（HH:MM）') from error
        owners = {row[0] for row in db.execute('SELECT actor_id FROM access_accounts WHERE enabled=1')}
        return task_values(fields, owners)

    def propose(self, db, command, actor):
        """Resolve one target, validate inputs, and snapshot the displayed revision."""
        op = command.operation
        employee = employee_by_number(db, command.employee_number) if command.employee_number else None
        employee_label = f'{employee.name} · {employee.number}' if employee else None
        draft = {'operation': op, 'command': command.model_dump(exclude_none=True), 'employee': employee_label,
                 'employee_id': employee.id if employee else None, 'employee_revision': employee.revision if employee else None}
        if isinstance(command, AttendanceCommand):
            return self.attendance_preview(db, draft, command, employee, actor)
        if op == 'employee_edit':
            return self.employee_preview(draft, command, employee, actor)
        if op in ('file_void', 'file_restore'):
            return self.file_preview(db, draft, command, actor)
        return self.task_preview(db, draft, command, actor, employee)

    @staticmethod
    def attendance_preview(db, draft, command, employee, actor):
        """Capture the existing registration and project a single-cell change."""
        require_attendance_manager(actor)
        day = date.fromisoformat(command.work_date)
        item = person(employee)
        check_day(item, day)
        row = current_row(db, employee.id, day)
        before = row['status'] if row else None
        op = command.operation
        if op == 'attendance_add' and before is not None:
            raise HTTPException(422, '这一天已有考勤，请改为修改考勤')
        if op != 'attendance_add' and before is None:
            raise HTTPException(422, '这一天尚未登记考勤')
        after = None if op == 'attendance_clear' else command.status or before
        old_late = before == 'present' and bool(row['late'])
        old_early = before == 'present' and bool(row['early_leave'])
        if after != 'present' and (command.late or command.early_leave):
            raise HTTPException(422, '只有出勤才可标记迟到或早退')
        late = after == 'present' and (old_late if command.late is None else command.late)
        early = after == 'present' and (old_early if command.early_leave is None else command.early_leave)
        if (before, old_late, old_early) == (after, late, early):
            raise HTTPException(422, '考勤内容没有变化')
        status_change = show_change('status', before or 'unregistered', after or 'unregistered')
        changes = [status_change]
        if before == 'present' or after == 'present':
            changes.extend((show_change('attendance_late', 'yes' if old_late else 'no', 'yes' if late else 'no'),
                            show_change('attendance_early', 'yes' if old_early else 'no', 'yes' if early else 'no')))
        return {**draft, 'title': f"{draft['employee']} · {command.work_date}", 'employee': None,
                'target': employee.id, 'revision': row['revision'] if row else 0,
                'values': {'status': after, 'late': late, 'early_leave': early}, 'changes': changes}

    @staticmethod
    def employee_preview(draft, command, employee, actor):
        """Show only the authorized Workbench-owned field being edited."""
        details = EmployeeDetails.model_validate({command.field: command.value or None}).model_dump(exclude_unset=True)
        verify_profile_permissions(actor, details)
        before = employee.details.get(command.field) or ''
        after = details[command.field] or ''
        if before == after:
            raise HTTPException(422, '档案字段已经是这个值')
        return {**draft, 'title': draft['employee'], 'target': employee.id, 'revision': employee.revision, 'values': details,
                'changes': [show_change(command.field, before, after, 'value')]}

    @staticmethod
    def file_preview(db, draft, command, actor):
        """Keep a restorable document bound to its original identifier and filing scope."""
        restore = command.operation == 'file_restore'
        rows = db.execute('SELECT id,revision FROM documents WHERE title=? AND employee_id IS ? AND (voided_at IS NOT NULL)=?',
                          (command.title, draft['employee_id'], restore)).fetchall()
        matches = []
        for row in rows:
            try:
                matches.append(editable_file(db, row['id'], row['revision'], actor, voided=restore))
            except AccessDenied:
                continue
        if len(matches) != 1:
            raise HTTPException(422, '请提供唯一的资料原件名称和归属员工工号')
        item = matches[0]
        before, after = ('voided', 'active') if restore else ('active', 'voided')
        changes = [show_change('status', before, after)]
        if not restore:
            if len(command.reason) > 160:
                raise HTTPException(422, '作废原因最多 160 字')
            changes.append(show_change('reason', None, command.reason, 'reason'))
        return {**draft, 'title': item.title, 'target': item.id, 'revision': item.revision,
                'changes': changes, 'category': item.category}

    def task_preview(self, db, draft, command, actor, employee):
        """Limit task changes to manual tasks in the right current state."""
        op = command.operation
        if op == 'task_add':
            values = self.task_fields(db, command, actor, employee=employee)
            changes = [show_change('title', None, values['title'], 'new_title'), show_change('due_date', None, values['due_date'], 'due_date'),
                       show_change('due_time', None, values['due_time'], 'due_time'), show_change('owner', None, actor.name)]
            return {**draft, 'title': values['title'], 'target': None, 'revision': None, 'values': values, 'changes': changes}
        matches = [task for task in task_rows(db) if task.title == command.title and
                   (employee is None or task.employee_id == employee.id)]
        if len(matches) != 1:
            raise HTTPException(422, '请提供唯一的待办名称，重名时可同时指定员工工号')
        task = matches[0]
        if task.reminder_kind:
            raise HTTPException(422, '这条提醒由员工档案生成，请调整对应档案信息')
        if (task.completed_at and op in ('task_edit', 'task_complete')) or (not task.completed_at and op == 'task_reopen'):
            raise HTTPException(422, '待办当前状态不支持该操作，请核对后重试')
        draft = {**draft, 'title': task.title, 'target': task.id, 'revision': task.revision, 'task_employee': task.employee_id}
        if op == 'task_edit':
            values = self.task_fields(db, command, actor, current=task)
            fields = [('title', 'new_title'), ('due_date', 'due_date'), ('due_time', 'due_time')]
            changes = [show_change(key, getattr(task, key), values[key], edit) for key, edit in fields]
            if not any(change['before'] != change['after'] for change in changes):
                raise HTTPException(422, '待办字段没有变化')
            return {**draft, 'values': values, 'changes': changes}
        before = 'completed' if task.completed_at else 'pending'
        after = {'task_complete': 'completed', 'task_reopen': 'pending', 'task_delete': 'deleted'}[op]
        return {**draft, 'changes': [show_change('status', before, after)]}

    def current(self, db, draft, actor):
        """Check the snapshot against the target and its current permissions."""
        try:
            command_type = AttendanceCommand if draft['operation'] in ATTENDANCE_OPERATIONS else MaintenanceCommand
            current = self.propose(db, command_type.model_validate(draft['command']), actor)
        except (HTTPException, AccessDenied, MissingRecord, StaleRecord):
            return False
        return current == draft

    def revise(self, db, draft, revision, actor):
        """Recompute the proposed values for the same record and operation."""
        allowed = REVISED_KEYS.get(draft['operation'], ())
        if not revision.changes or revision.changes.keys() - set(allowed):
            raise HTTPException(422, '请在此审核卡的可编辑字段内修改')
        try:
            command = MaintenanceCommand.model_validate({**draft['command'], **revision.changes})
        except ValidationError as error:
            raise HTTPException(422, '请核对修改值及必填项目') from error
        return self.propose(db, command, actor)

    def execute(self, db, row, draft, actor):
        """Commit the original record and persist one audit event for the human confirmation."""
        op = draft['operation']
        identifier, revision = draft['target'], draft['revision']
        documents = []
        if op in ATTENDANCE_OPERATIONS:
            item = person(employee_by_number(db, draft['command']['employee_number']))
            form = CellSave(employee_id=identifier, work_date=draft['command']['work_date'],
                            expected_revision=revision, **draft['values'])
            save_attendance_cell(db, actor, item, form, review_id=row['id'], preserve_note=True)
            href = '/?panel=hr-workbench'
        elif op == 'employee_edit':
            update_employee(db, identifier, revision, fields={}, details=draft['values'], actor=actor)
            self.workbench.sync_reminders(db)
            href = '/?panel=hr-workbench&employee=' + identifier
        elif op in ('file_void', 'file_restore'):
            item = change_file_void_state(db, identifier, revision, actor, draft['command'].get('reason', ''), restore=op == 'file_restore')
            href = '/?panel=hr-workbench&library=' + ('archived' if op == 'file_void' else 'active')
            href += '&employee=' + item.employee_id if item.employee_id else '&scope=office'
            if op == 'file_restore':
                documents.append({'name': item.title, 'href': '/hr-archive' + material_view(item)['file_url']})
        else:
            if op == 'task_add':
                identifier = row['id']
                add_task_row(db, Task(id=identifier, **draft['values'], created_at=now_text(), created_by=actor.name), actor)
            elif op == 'task_edit':
                edit_task_row(db, identifier, revision, actor, draft['values'])
            elif op == 'task_complete':
                complete_task_rows(db, [require_task(db, identifier)], actor, review_id=row['id'])
            elif op == 'task_reopen':
                reopen_task_row(db, identifier, revision, actor)
            else:
                delete_task_row(db, identifier, revision, actor)
            href = '/?panel=hr-workbench&tasks=' + (draft.get('task_employee') or draft['employee_id'] or 'all')
        record_audit(db, actor, 'hr.maintenance.applied', row['id'], '会话维护审核 ' + row['id'],
                     {'operation': op, 'target': identifier, 'initiator': row['actor_id'], 'version': row['version'],
                      'employee_id': draft.get('task_employee') or draft['employee_id'], 'changes': draft['changes']})
        return {'count': 1, 'executed_by': actor.name, 'executed_at': now_text(), 'workbench_href': href,
                'audit_href': '/hr-archive/api/workbench/audit?q=' + row['id'], 'maintenance': {'operation': op, 'title': draft['title']},
                'documents': documents}
