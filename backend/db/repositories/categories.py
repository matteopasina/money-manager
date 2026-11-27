"""Categories and the keyword rules that assign them."""
from __future__ import annotations

import sqlite3

from backend.db.connection import Database
from backend.errors import Conflict, NotFound
from backend.db.seed import DEFAULT_CATEGORIES, DEFAULT_RULES
from backend.domain import Category, KeywordRule

# Tables that reference a category by name (no FK): renamed together.
_CATEGORY_REFERENCES = (("transactions", "category"), ("keyword_rules", "category_name"), ("budgets", "category_name"))


def _category(r) -> Category:
    return Category(id=r["id"], name=r["name"], color=r["color"],
                    is_income=bool(r["is_income"]), is_transfer=bool(r["is_transfer"]))


def _rule(r) -> KeywordRule:
    return KeywordRule(id=r["id"], keyword=r["keyword"], category_name=r["category_name"],
                       match_field=r["match_field"], priority=r["priority"])


class CategoryRepository:
    def __init__(self, db: Database):
        self.db = db

    def list(self) -> list[Category]:
        with self.db.connect() as conn:
            return [_category(r) for r in conn.execute("SELECT * FROM categories ORDER BY name")]

    def transfer_names(self) -> set[str]:
        """Transfer categories, excluded from both incoming cash and spending."""
        with self.db.connect() as conn:
            return {r["name"] for r in conn.execute("SELECT name FROM categories WHERE is_transfer = 1")}

    def upsert(self, cat: Category) -> Category:
        """Insert, or update by id; a rename is carried to transactions, rules and
        budgets. NotFound for an unknown id, Conflict for a duplicate name."""
        try:
            return self._upsert(cat)
        except sqlite3.IntegrityError as exc:
            raise Conflict("A category with this name already exists") from exc

    def _upsert(self, cat: Category) -> Category:
        with self.db.connect() as conn:
            if cat.id:
                previous = conn.execute("SELECT name FROM categories WHERE id = ?", (cat.id,)).fetchone()
                if previous is None:
                    raise NotFound("Category not found")
                conn.execute("UPDATE categories SET name=?, color=?, is_income=?, is_transfer=? WHERE id=?",
                             (cat.name, cat.color, int(cat.is_income), int(cat.is_transfer), cat.id))
                if previous["name"] != cat.name:
                    for table, column in _CATEGORY_REFERENCES:
                        conn.execute(f"UPDATE {table} SET {column} = ? WHERE {column} = ?", (cat.name, previous["name"]))
                return cat
            cur = conn.execute("INSERT INTO categories (name, color, is_income, is_transfer) VALUES (?, ?, ?, ?)",
                               (cat.name, cat.color, int(cat.is_income), int(cat.is_transfer)))
        return Category(id=cur.lastrowid, name=cat.name, color=cat.color,
                        is_income=cat.is_income, is_transfer=cat.is_transfer)

    def delete(self, category_id: int) -> None:
        with self.db.connect() as conn:
            conn.execute("DELETE FROM categories WHERE id = ?", (category_id,))

    def reset_default_colors(self) -> int:
        """Default categories back to their default color (on demand only)."""
        with self.db.connect() as conn:
            return conn.executemany("UPDATE categories SET color=? WHERE name=?",
                                    [(color, name) for name, color, _, _ in DEFAULT_CATEGORIES]).rowcount

    # ── Keyword rules ──────────────────────────────────────────────────────────

    def rules(self) -> list[KeywordRule]:
        """Highest priority first — the order they are applied in."""
        with self.db.connect() as conn:
            return [_rule(r) for r in conn.execute("SELECT * FROM keyword_rules ORDER BY priority DESC, keyword")]

    def upsert_rule(self, rule: KeywordRule) -> KeywordRule:
        keyword = rule.keyword.lower()
        with self.db.connect() as conn:
            if rule.id:
                conn.execute("UPDATE keyword_rules SET keyword=?, category_name=?, match_field=?, priority=? WHERE id=?",
                             (keyword, rule.category_name, rule.match_field, rule.priority, rule.id))
                return rule
            cur = conn.execute("INSERT INTO keyword_rules (keyword, category_name, match_field, priority) VALUES (?, ?, ?, ?)",
                               (keyword, rule.category_name, rule.match_field, rule.priority))
        return KeywordRule(id=cur.lastrowid, keyword=keyword, category_name=rule.category_name,
                           match_field=rule.match_field, priority=rule.priority)

    def delete_rule(self, rule_id: int) -> None:
        with self.db.connect() as conn:
            conn.execute("DELETE FROM keyword_rules WHERE id = ?", (rule_id,))

    def seed_default_rules(self) -> tuple[int, int]:
        """Insert the default rules whose keyword is not there yet. (inserted, skipped)."""
        with self.db.connect() as conn:
            existing = {r[0].lower() for r in conn.execute("SELECT keyword FROM keyword_rules")}
            new = [rule for rule in DEFAULT_RULES if rule[0].lower() not in existing]
            conn.executemany("INSERT INTO keyword_rules (keyword, category_name, match_field, priority) VALUES (?, ?, ?, ?)", new)
        return len(new), len(DEFAULT_RULES) - len(new)
