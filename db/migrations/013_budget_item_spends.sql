-- 013 : dépenses réelles des lignes de budget (module Investissements › Budgets).
-- Le montant d'une ligne (budget_items.amount) devient son montant « prévu » ; chaque dépense déjà faite sur la
-- ligne est enregistrée ici. Ces dépenses restent propres au budget : ce ne sont pas des transactions (ni Dépenses
-- du mois, ni Budget mensuel, ni reste disponible, ni caisse, ni rapports). Le dépassement du prévu est permis.

-- Clé composite (id, user_id) pour la clé étrangère des dépenses (aucune référence croisée entre utilisateurs)
ALTER TABLE budget_items ADD CONSTRAINT budget_items_id_user_key UNIQUE (id, user_id);

CREATE TABLE IF NOT EXISTS budget_item_spends (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id    uuid NOT NULL,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  amount     bigint NOT NULL CHECK (amount > 0),
  spent_at   date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (item_id, user_id) REFERENCES budget_items (id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS budget_item_spends_item_idx ON budget_item_spends (user_id, item_id, spent_at);
