// Budgets (rentrée scolaire, travaux, voyage, fête…) : catégories et lignes (libellé, montant prévu) avec leurs
// dépenses réelles (budget_item_spends, 013), sans lien avec la caisse, le budget mensuel ni les dépenses du mois.
// Modèle partagé par l'interface et le PDF.

/** Dépense réelle d'une ligne : libellé, montant, jour "YYYY-MM-DD". */
export type BudgetSpend = { id: string; label: string; amount: number; day: string };
/** Ligne : libellé, montant prévu (amount) et dépenses réelles. */
export type BudgetItem = { id: string; label: string; amount: number; position: number; spends: BudgetSpend[] };
export type BudgetCategory = { id: string; name: string; position: number; items: BudgetItem[] };
export type Budget = { id: string; name: string; categories: BudgetCategory[] };
export type BudgetSummary = { id: string; name: string; categories: number; items: number; total: number; spent: number };

/** Dépenses d'une ligne, de la plus récente à la plus ancienne. */
export const sortedSpends = (i: BudgetItem) =>
  [...i.spends].sort((a, b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id));

/** Prévu, dépensé et reste (négatif : dépassement, permis et seulement signalé). */
export function usage(planned: number, spent: number) {
  const rest = planned - spent;
  return { planned, spent, rest, over: rest < 0, pct: planned > 0 ? Math.min(100, (spent / planned) * 100) : spent > 0 ? 100 : 0 };
}

/** Catégories et lignes dans l'ordre, dépensé par ligne, sous-totaux (prévu et dépensé), totaux et nombres. */
export function budgetTotals(b: Budget) {
  const categories = [...b.categories]
    .sort((x, y) => x.position - y.position)
    .map((c) => {
      const items = [...c.items]
        .sort((x, y) => x.position - y.position)
        .map((i) => ({ ...i, spent: i.spends.reduce((a, s) => a + s.amount, 0) }));
      return {
        ...c,
        items,
        subtotal: items.reduce((a, i) => a + i.amount, 0),
        spent: items.reduce((a, i) => a + i.spent, 0),
      };
    });
  return {
    categories,
    total: categories.reduce((a, c) => a + c.subtotal, 0),
    spent: categories.reduce((a, c) => a + c.spent, 0),
    lines: categories.reduce((a, c) => a + c.items.length, 0),
  };
}

/** « Budget-Rentree-scolaire-2026-11-23.pdf » (date du jour), sans accents. */
export function budgetFilename(name: string, day: string) {
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `Budget-${slug || "budget"}-${day}.pdf`;
}
