-- Boss Board v1: Sales workbench personId ↔ HR employee, matched by Feishu user_id within one company tenant.
CREATE TABLE boss_board_person_links (
    tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 128),
    person_id TEXT NOT NULL CHECK (length(person_id) BETWEEN 1 AND 128),
    employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    feishu_user_id TEXT NOT NULL CHECK (length(feishu_user_id) BETWEEN 1 AND 128),
    linked_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, person_id),
    UNIQUE (tenant_id, employee_id)
);
