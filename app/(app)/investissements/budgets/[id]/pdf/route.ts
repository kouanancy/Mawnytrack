import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { budgetFilename, budgetTotals, sortedSpends } from "@/lib/budgets";
import { getBudget } from "@/lib/budgets-server";
import { fmt } from "@/lib/format";
import { APP_TZ, localDayTime, longDay } from "@/lib/month";
import { pdfResponse, tablePdf, type TableRow } from "@/lib/pdf";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Budget en PDF (A4 portrait, fond blanc) : en-tête « BUDGET », nom et « Établi le », trois cases (Prévu,
 * Dépensé, Reste ou Dépassement), tableau Désignation · Prévu · Dépensé · Reste par catégorie, dépenses de chaque
 * ligne en petit sous elle (date, libellé, montant), sous-totaux et total sur les trois colonnes, pied de page.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return new Response("Session expirée. Reconnectez-vous.", { status: 401 });
  const { id } = await params;
  if (!UUID_RE.test(id)) return new Response("Introuvable", { status: 404 });
  const b = await getBudget(session.user.id, id);
  if (!b) return new Response("Introuvable", { status: 404 });
  const today = localDayTime(new Date(), APP_TZ).day;
  const { categories, total, spent } = budgetTotals(b);
  // Reste négatif : dépassement (permis, seulement signalé), écrit avec un signe moins
  const rest = (planned: number, used: number) => (planned - used < 0 ? `-${fmt(used - planned)}` : fmt(planned - used));
  const dshort = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

  const rows: TableRow[] = categories.flatMap((c) => [
    { cells: [c.name.toUpperCase(), null, null, null], style: "group" as const },
    ...c.items.flatMap((i): TableRow[] => [
      { cells: [i.label, fmt(i.amount), fmt(i.spent), rest(i.amount, i.spent)] },
      // Dépenses de la ligne en petit sous elle : date, libellé, montant
      ...sortedSpends(i)
        .reverse()
        .map((s): TableRow => ({ cells: [`${dshort(s.day)} · ${s.label}`, "", fmt(s.amount), ""], style: "detail" })),
    ]),
    { cells: [`Sous-total ${c.name}`, fmt(c.subtotal), fmt(c.spent), rest(c.subtotal, c.spent)], style: "subtotal" as const },
  ]);
  const bytes = await tablePdf({
    title: `Budget · ${b.name}`,
    subtitle: "BUDGET",
    rightLines: [b.name, `Établi le ${longDay(today).replace(/^1 /, "1er ")}`],
    boxes: [
      { label: "Prévu", value: `${fmt(total)} FCFA` },
      { label: "Dépensé", value: `${fmt(spent)} FCFA` },
      { label: total - spent < 0 ? "Dépassement" : "Reste", value: `${fmt(Math.abs(total - spent))} FCFA` },
    ],
    hideTitle: true,
    footerLeft: `Mawnytrack · Budget · ${b.name}`,
    columns: [
      { label: "Désignation", width: 46 },
      { label: "Prévu", width: 18, align: "right" },
      { label: "Dépensé", width: 18, align: "right" },
      { label: "Reste", width: 18, align: "right" },
    ],
    rows,
    empty: "Aucune ligne.",
    footer: [{ cells: ["Total", fmt(total), fmt(spent), rest(total, spent)], style: "total" }],
  });
  return pdfResponse(bytes, budgetFilename(b.name, today));
}
