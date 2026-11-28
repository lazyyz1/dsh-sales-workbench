"""Persist reviewed field pairs independently of expiring roster previews."""

import json
from uuid import uuid4

from local_store import now_text


def employee_field(employee, field):
    value = employee.details.get("mobile") if field == "mobile" else getattr(employee, field)
    return value.strip() if isinstance(value, str) else value or ""


def record_baselines(db, source_key, source_user_id, values):
    db.executemany("""INSERT INTO roster_field_baselines VALUES (?,?,?,hr_encrypt(?))
                      ON CONFLICT(source_key, source_user_id, field) DO UPDATE SET confirmed_value=excluded.confirmed_value""",
                   [(source_key, source_user_id, field, json.dumps(value, ensure_ascii=False)) for field, value in values.items()])


def review_fields(db, source_key, source_user_id, conflicts):
    if not conflicts:
        return []
    retained = {}
    for row in db.execute("""SELECT field,hr_decrypt(values_json) AS decoded FROM roster_field_reviews
                             WHERE source_key=? AND source_user_id=? AND reusable=1""", (source_key, source_user_id)):
        values = json.loads(row["decoded"])
        retained[row["field"]] = {"local": values["local"], "feishu": values["feishu"]}
    return [field for field, pair in conflicts.items() if pair != retained.get(field)]


def observe_conflicts(db, source_key, source_user_id, employee_id, conflicts, *, field_only=None):
    """Persist new pairs and retire pairs replaced by later successful reads."""
    key = (source_key, source_user_id)
    active = {row["field"]: row for row in db.execute("""SELECT id, field, status, hr_decrypt(values_json) AS decoded
              FROM roster_field_reviews WHERE source_key=? AND source_user_id=? AND (status='pending' OR reusable=1)""", key)}
    fields = {field_only} if field_only is not None else active.keys() | conflicts.keys()
    for field in fields:
        pair = conflicts.get(field)
        existing = active.get(field)
        if existing:
            observed = json.loads(existing["decoded"])
            if pair == {"local": observed["local"], "feishu": observed["feishu"]}:
                continue
            if existing["status"] == "pending":
                db.execute("UPDATE roster_field_reviews SET status='superseded' WHERE id=?", (existing["id"],))
            else:
                db.execute("UPDATE roster_field_reviews SET reusable=0 WHERE id=?", (existing["id"],))
        if pair:
            baseline = db.execute("""SELECT hr_decrypt(confirmed_value) FROM roster_field_baselines
                                  WHERE source_key=? AND source_user_id=? AND field=?""", (*key, field)).fetchone()
            values = {**pair, "baseline": json.loads(baseline[0]) if baseline else None}
            db.execute("""INSERT INTO roster_field_reviews
                          (id,employee_id,source_key,source_user_id,field,values_json,status,observed_at)
                          VALUES (?,?,?,?,?,hr_encrypt(?),'pending',?)""",
                       (uuid4().hex, employee_id, *key, field, json.dumps(values, ensure_ascii=False), now_text()))


def current_review(db, identifier, source_key):
    return db.execute("""SELECT *, hr_decrypt(values_json) AS decoded FROM roster_field_reviews
                         WHERE id=? AND source_key=?""", (identifier, source_key)).fetchone()


def review_page(db, source_key, actor, pending, page, size, query, labels, fields=()):
    """Page through field reviews; `fields` limits the page and counts the remaining pending fields apart."""
    clauses = ["r.source_key = ?", "r.status = 'pending'" if pending else "r.status != 'pending'"]
    params = [source_key]
    if not actor.view_sensitive:
        clauses.append("r.field != 'mobile'")
    others = None
    if fields:
        visible = "" if actor.view_sensitive else " AND field != 'mobile'"
        others = db.execute(f"""SELECT count(*) FROM roster_field_reviews WHERE source_key=? AND status='pending'{visible}
                               AND field NOT IN (SELECT value FROM json_each(?))""", (source_key, json.dumps(list(fields)))).fetchone()[0]
        clauses.append("r.field IN (SELECT value FROM json_each(?))")
        params.append(json.dumps(list(fields)))
    if query:
        fields = [field for field, label in labels.items() if query.casefold() in label.casefold()]
        clauses.append("""(instr(lower(e.number),lower(?)) > 0 OR instr(lower(json_extract(e.profile, '$.name')),lower(?)) > 0
                          OR instr(lower(r.field),lower(?)) > 0 OR r.field IN (SELECT value FROM json_each(?)))""")
        params.extend([query, query, query, json.dumps(fields)])
    where = " AND ".join(clauses)
    joined = "FROM roster_field_reviews r JOIN employees e ON e.id=r.employee_id"
    total = db.execute(f"SELECT count(*) {joined} WHERE {where}", params).fetchone()[0]
    page = min(page, max(1, (total + size - 1) // size))
    rows = []
    for row in db.execute(f"""SELECT r.id, r.field, r.status, r.observed_at, r.decided_at, r.decided_by, r.deferred_at, r.deferred_by,
                            e.number, json_extract(e.profile, '$.name') AS name,
                            hr_decrypt(r.values_json) AS decoded
                            {joined} WHERE {where}
                            ORDER BY CASE WHEN r.status='pending' AND r.deferred_at IS NOT NULL THEN 1 ELSE 0 END,
                                     r.observed_at DESC,r.id DESC LIMIT ? OFFSET ?""",
                          (*params, size, (page - 1) * size)):
        item = dict(row)
        values = json.loads(item.pop("decoded"))
        rows.append({**item, **values})
    result = {"items": rows, "total": total, "page": page, "page_size": size}
    if others is not None:
        result["other_pending"] = others
    return result
