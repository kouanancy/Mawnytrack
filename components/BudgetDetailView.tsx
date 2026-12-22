"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import {
  addCategory,
  addItem,
  addSpend,
  deleteBudget,
  deleteCategory,
  deleteItem,
  deleteSpend,
  duplicateBudget,
  renameBudget,
  renameCategory,
  reorderCategories,
  reorderItems,
  updateItem,
} from "@/app/(app)/investissements/budget-actions";
import { IcoBack, IcoChev, IcoPrint, IcoTrash } from "@/components/Icons";
import { PdfPreview } from "@/components/PdfPreview";
import { useToast } from "@/components/Toast";
import { budgetFilename, budgetTotals, sortedSpends, usage, type Budget, type BudgetItem, type BudgetSpend } from "@/lib/budgets";
import { fmt, formatInput, parseAmount, plural } from "@/lib/format";
import { tempId } from "@/lib/ledger";

type Op =
  | { type: "name"; name: string }
  | { type: "addCat"; id: string; name: string }
  | { type: "renameCat"; id: string; name: string }
  | { type: "delCat"; id: string }
  | { type: "orderCats"; ids: string[] }
  | { type: "addItem"; catId: string; item: BudgetItem }
  | { type: "editItem"; item: BudgetItem }
  | { type: "delItem"; id: string }
  | { type: "orderItems"; catId: string; ids: string[] }
  | { type: "addSpend"; itemId: string; spend: BudgetSpend }
  | { type: "delSpend"; id: string };

function reduce(b: Budget, op: Op): Budget {
  const cats = b.categories;
  switch (op.type) {
    case "name":
      return { ...b, name: op.name };
    case "addCat":
      return { ...b, categories: [...cats, { id: op.id, name: op.name, position: Math.max(0, ...cats.map((c) => c.position)) + 1, items: [] }] };
    case "renameCat":
      return { ...b, categories: cats.map((c) => (c.id === op.id ? { ...c, name: op.name } : c)) };
    case "delCat":
      return { ...b, categories: cats.filter((c) => c.id !== op.id) };
    case "orderCats": {
      const pos = new Map(op.ids.map((id, k) => [id, k + 1]));
      return { ...b, categories: cats.map((c) => ({ ...c, position: pos.get(c.id) ?? c.position })) };
    }
    case "addItem":
      return { ...b, categories: cats.map((c) => (c.id === op.catId ? { ...c, items: [...c.items, op.item] } : c)) };
    case "editItem":
      return { ...b, categories: cats.map((c) => ({ ...c, items: c.items.map((i) => (i.id === op.item.id ? op.item : i)) })) };
    case "delItem":
      return { ...b, categories: cats.map((c) => ({ ...c, items: c.items.filter((i) => i.id !== op.id) })) };
    case "addSpend":
      return {
        ...b,
        categories: cats.map((c) => ({ ...c, items: c.items.map((i) => (i.id === op.itemId ? { ...i, spends: [op.spend, ...i.spends] } : i)) })),
      };
    case "delSpend":
      return {
        ...b,
        categories: cats.map((c) => ({ ...c, items: c.items.map((i) => ({ ...i, spends: i.spends.filter((s) => s.id !== op.id) })) })),
      };
    case "orderItems": {
      const pos = new Map(op.ids.map((id, k) => [id, k + 1]));
      return {
        ...b,
        categories: cats.map((c) => (c.id === op.catId ? { ...c, items: c.items.map((i) => ({ ...i, position: pos.get(i.id) ?? i.position })) } : c)),
      };
    }
  }
}

type Drag = { kind: "cat"; id: string; order: string[] } | { kind: "item"; catId: string; id: string; order: string[] };

/**
 * Fiche d'un budget : nom modifiable, bandeau Prévu · Dépensé · Reste avec jauge, catégories dépliables (plusieurs
 * ouvertes à la fois, « dépensé / prévu » et reste ou dépassement) avec leurs lignes, ajout enchaîné de lignes,
 * création, renommage et suppression de catégories. Une ligne affiche « dépensé / prévu », une jauge et son reste ;
 * un appui l'ouvre sur ses dépenses réelles (liste, ajout, suppression ; dépassement permis, seulement signalé).
 * Appui long ou « Modifier la ligne » : libellé et prévu. Glisser-déposer des lignes et des catégories (ou flèches
 * haut et bas sur les poignées), totaux, duplication, suppression, impression. Ces dépenses restent propres au
 * budget : ce ne sont pas des transactions.
 */
export function BudgetDetailView({ data, today, fresh }: { data: Budget; today: string; fresh: boolean }) {
  const router = useRouter();
  const [view, apply] = useOptimistic(data, reduce);
  const [, startTransition] = useTransition();
  const toast = useToast();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [editName, setEditName] = useState(false);
  const [creating, setCreating] = useState(fresh && data.categories.length === 0);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmItem, setConfirmItem] = useState<string | null>(null);
  // Ligne ouverte sur ses dépenses (une à la fois) et dépense en attente de confirmation de suppression
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [confirmSpend, setConfirmSpend] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmCat, setConfirmCat] = useState<string | null>(null);
  const [askDelete, setAskDelete] = useState(false);
  const [preview, setPreview] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const { categories, total, spent, lines } = budgetTotals(view);
  const all = usage(total, spent);
  // Ordre provisoire pendant un glisser-déposer
  const shownCats =
    drag?.kind === "cat" ? drag.order.map((id) => categories.find((c) => c.id === id)!).filter(Boolean) : categories;
  const itemsOf = <T extends BudgetItem>(catId: string, items: T[]): T[] =>
    drag?.kind === "item" && drag.catId === catId ? drag.order.map((id) => items.find((i) => i.id === id)!).filter(Boolean) : items;

  // Champ à focaliser dès qu'il apparaît (la catégorie créée n'est rendue qu'au retour des données du serveur)
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (!focusId) return;
    const el = document.getElementById(focusId);
    if (el) {
      el.focus();
      setFocusId(null);
    }
  });
  const focusLabel = (catId: string) => setFocusId(`bi-l-${catId}`);
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  function saveName(name: string) {
    setEditName(false);
    const n = name.trim();
    if (!n || n === view.name) return;
    startTransition(async () => {
      apply({ type: "name", name: n });
      const r = await renameBudget(view.id, n);
      if (!r.ok) toast(r.error);
    });
  }

  function createCategory(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
    if (!name) return toast("Indiquez le nom de la catégorie");
    setCreating(false);
    const temp = tempId();
    startTransition(async () => {
      apply({ type: "addCat", id: temp, name });
      const r = await addCategory(view.id, name);
      if (!r.ok) return toast(r.error);
      // La nouvelle catégorie s'ouvre aussitôt, libellé de la première ligne prêt à la saisie
      setOpen((s) => new Set(s).add(r.id!));
      focusLabel(r.id!);
    });
  }

  function addLine(catId: string, form: HTMLFormElement) {
    const f = new FormData(form);
    const label = String(f.get("label") ?? "").trim();
    const amount = parseAmount(String(f.get("amount") ?? ""));
    if (!label) return toast("Indiquez un libellé");
    form.reset();
    focusLabel(catId);
    const cat = view.categories.find((c) => c.id === catId);
    const position = Math.max(0, ...(cat?.items.map((i) => i.position) ?? [])) + 1;
    startTransition(async () => {
      apply({ type: "addItem", catId, item: { id: tempId(), label, amount, position, spends: [] } });
      const r = await addItem(catId, label, amount);
      if (!r.ok) toast(r.error);
    });
  }

  function saveItem(item: BudgetItem, label: string, amount: number) {
    setEditing(null);
    startTransition(async () => {
      apply({ type: "editItem", item: { ...item, label, amount } });
      const r = await updateItem(item.id, label, amount);
      toast(r.ok ? "Ligne modifiée" : r.error);
    });
  }

  function newSpend(item: BudgetItem, form: HTMLFormElement) {
    const f = new FormData(form);
    const amount = parseAmount(String(f.get("amount") ?? ""));
    if (!amount) return toast("Saisissez un montant");
    const label = String(f.get("label") ?? "").trim() || "Dépense";
    const day = String(f.get("date") ?? "") || today;
    form.reset();
    form.querySelector<HTMLInputElement>("input")?.focus();
    startTransition(async () => {
      apply({ type: "addSpend", itemId: item.id, spend: { id: tempId(), label, amount, day } });
      const r = await addSpend(item.id, amount, label, day);
      toast(r.ok ? `${fmt(amount)} FCFA dépensés sur « ${item.label} »` : r.error);
    });
  }

  function removeSpend(id: string) {
    setConfirmSpend(null);
    startTransition(async () => {
      apply({ type: "delSpend", id });
      const r = await deleteSpend(id);
      toast(r.ok ? "Dépense supprimée" : r.error);
    });
  }

  function removeItem(id: string) {
    setConfirmItem(null);
    setOpenItem(null);
    startTransition(async () => {
      apply({ type: "delItem", id });
      const r = await deleteItem(id);
      toast(r.ok ? "Ligne supprimée" : r.error);
    });
  }

  function saveCatName(id: string, name: string) {
    setRenaming(null);
    const n = name.trim();
    if (!n) return;
    startTransition(async () => {
      apply({ type: "renameCat", id, name: n });
      const r = await renameCategory(id, n);
      toast(r.ok ? "Catégorie renommée" : r.error);
    });
  }

  function removeCategory(id: string) {
    setConfirmCat(null);
    startTransition(async () => {
      apply({ type: "delCat", id });
      const r = await deleteCategory(id);
      toast(r.ok ? "Catégorie supprimée" : r.error);
    });
  }

  function commit(d: Drag) {
    if (d.order.some((id) => id.startsWith("tmp-"))) return;
    startTransition(async () => {
      if (d.kind === "cat") {
        apply({ type: "orderCats", ids: d.order });
        const r = await reorderCategories(view.id, d.order);
        if (!r.ok) toast(r.error);
      } else {
        apply({ type: "orderItems", catId: d.catId, ids: d.order });
        const r = await reorderItems(d.catId, d.order);
        if (!r.ok) toast(r.error);
      }
    });
  }

  // Glisser-déposer au pointeur (souris ou doigt) : l'élément suit la position verticale parmi ses voisins
  useEffect(() => {
    if (!drag) return;
    const selector = drag.kind === "cat" ? "[data-bcat]" : `[data-bcat="${drag.catId}"] [data-bitem]`;
    const attr = drag.kind === "cat" ? "bcat" : "bitem";
    const move = (e: PointerEvent) => {
      const els = [...(listRef.current?.querySelectorAll<HTMLElement>(selector) ?? [])].filter((el) => el.dataset[attr] !== drag.id);
      const idx = els.findIndex((el) => {
        const r = el.getBoundingClientRect();
        return e.clientY < r.top + r.height / 2;
      });
      const rest = els.map((el) => el.dataset[attr]!);
      const order = idx < 0 ? [...rest, drag.id] : [...rest.slice(0, idx), drag.id, ...rest.slice(idx)];
      if (order.join() !== drag.order.join()) setDrag({ ...drag, order });
    };
    const up = () => {
      const original =
        drag.kind === "cat"
          ? categories.map((c) => c.id)
          : (categories.find((c) => c.id === drag.catId)?.items.map((i) => i.id) ?? []);
      if (drag.order.join() !== original.join()) commit(drag);
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
    window.addEventListener("pointercancel", up, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  });

  /** Flèches haut et bas sur une poignée : déplacer d'un rang. */
  function keyMove(e: React.KeyboardEvent, d: Drag) {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const ids = [...d.order];
    const k = ids.indexOf(d.id), j = e.key === "ArrowUp" ? k - 1 : k + 1;
    if (j < 0 || j >= ids.length) return;
    [ids[k], ids[j]] = [ids[j], ids[k]];
    commit({ ...d, order: ids });
    const sel = d.kind === "cat" ? `[data-bcat="${d.id}"] .bud-handle` : `[data-bitem="${d.id}"] .bud-handle`;
    requestAnimationFrame(() => document.querySelector<HTMLElement>(sel)?.focus());
  }

  function duplicate() {
    startTransition(async () => {
      const r = await duplicateBudget(view.id);
      if (!r.ok) return toast(r.error);
      toast("Budget dupliqué");
      router.push(`/investissements/budgets/${r.id}`);
    });
  }

  function removeBudget() {
    if (!askDelete) return setAskDelete(true);
    startTransition(async () => {
      const r = await deleteBudget(view.id);
      if (!r.ok) return toast(r.error);
      toast("Budget supprimé");
      router.replace("/investissements?vue=budgets");
    });
  }

  return (
    <div className="bud-page">
      <div className="phead-bar">
        <Link className="btn ghost sm" href="/investissements?vue=budgets">
          <IcoBack /> Budgets
        </Link>
        <button type="button" className="iconbtn" aria-label="Imprimer ou partager le budget" title="Imprimer ou partager" onClick={() => setPreview(true)}>
          <IcoPrint />
        </button>
      </div>

      <header className="bud-title">
        {editName ? (
          <input
            className="bud-name-input"
            aria-label="Nom du budget"
            maxLength={80}
            defaultValue={view.name}
            autoFocus
            onBlur={(e) => saveName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") setEditName(false);
            }}
          />
        ) : (
          <h1>
            <button type="button" className="bud-name" title="Modifier le nom" onClick={() => setEditName(true)}>
              {view.name}
            </button>
          </h1>
        )}
        <span>
          Budget · {categories.length} {plural(categories.length, "catégorie", "catégories")} · {lines}{" "}
          {plural(lines, "ligne", "lignes")}
        </span>
      </header>

      <section className="hero bud-hero" aria-label="Chiffres du budget">
        <div className="bud-banner">
          <div>
            <span>Prévu</span>
            <strong className="num">{fmt(total)}</strong>
          </div>
          <div>
            <span>Dépensé</span>
            <strong className="num">{fmt(spent)}</strong>
          </div>
          <div>
            <span>{all.over ? "Dépassement" : "Reste"}</span>
            <strong className={`num${all.over ? " bud-over" : ""}`}>{fmt(Math.abs(all.rest))}</strong>
          </div>
        </div>
        <div className="bar" role="img" aria-label={`${Math.round(all.pct)} % du prévu dépensé`}>
          <i className={all.over ? "warn" : ""} style={{ width: `${all.pct}%` }} />
        </div>
        <p className="bud-note">
          Ces dépenses sont suivies ici uniquement : elles n&apos;apparaissent pas dans les Dépenses du mois.
        </p>
      </section>

      <div className="bud-cats" ref={listRef}>
        {shownCats.map((c) => {
          const isOpen = open.has(c.id);
          const temp = c.id.startsWith("tmp-");
          const items = itemsOf(c.id, c.items);
          return (
            <section key={c.id} className={`bud-cat${drag?.kind === "cat" && drag.id === c.id ? " dragging" : ""}`} data-bcat={c.id}>
              <div className="bud-cat-head">
                <button
                  type="button"
                  className="bud-handle"
                  aria-label={`Déplacer la catégorie ${c.name} (flèches haut et bas)`}
                  title="Glisser pour changer l'ordre"
                  disabled={temp}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    setDrag({ kind: "cat", id: c.id, order: categories.map((x) => x.id) });
                  }}
                  onKeyDown={(e) => keyMove(e, { kind: "cat", id: c.id, order: categories.map((x) => x.id) })}
                >
                  ⋮⋮
                </button>
                {renaming === c.id ? (
                  <input
                    className="bud-cat-input"
                    aria-label="Nom de la catégorie"
                    maxLength={60}
                    defaultValue={c.name}
                    autoFocus
                    onBlur={(e) => saveCatName(c.id, e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") setRenaming(null);
                    }}
                  />
                ) : (
                  <button type="button" className="bud-cat-toggle" aria-expanded={isOpen} disabled={temp} onClick={() => toggle(c.id)}>
                    <span className="meta">
                      <b>{c.name}</b>
                      <span>
                        {c.items.length} {plural(c.items.length, "ligne", "lignes")}
                      </span>
                    </span>
                    {(() => {
                      const u = usage(c.subtotal, c.spent);
                      return (
                        <span className="bud-cat-fig num">
                          <span className="bud-sub">
                            {fmt(c.spent)} / {fmt(c.subtotal)}
                          </span>
                          {u.over ? <span className="warn-t">Dépassement {fmt(-u.rest)}</span> : <span>Reste {fmt(u.rest)}</span>}
                        </span>
                      );
                    })()}
                    <span className="bud-chev" aria-hidden="true">
                      <IcoChev />
                    </span>
                  </button>
                )}
              </div>
              {isOpen && (
                <div className="bud-cat-body">
                  {items.length ? (
                    <div className="bud-items">
                      {items.map((i) =>
                        editing === i.id ? (
                          <ItemEditor key={i.id} item={i} onSave={(l, a) => saveItem(i, l, a)} onCancel={() => setEditing(null)} />
                        ) : (
                          <ItemRow
                            key={i.id}
                            item={i}
                            open={openItem === i.id}
                            today={today}
                            dragging={drag?.kind === "item" && drag.id === i.id}
                            confirmItem={confirmItem === i.id}
                            confirmSpend={confirmSpend}
                            onToggle={() => {
                              setOpenItem(openItem === i.id ? null : i.id);
                              setConfirmItem(null);
                              setConfirmSpend(null);
                            }}
                            onLongPress={() => setEditing(i.id)}
                            onHandleDown={() => setDrag({ kind: "item", catId: c.id, id: i.id, order: c.items.map((x) => x.id) })}
                            onHandleKey={(e) => keyMove(e, { kind: "item", catId: c.id, id: i.id, order: c.items.map((x) => x.id) })}
                            onAddSpend={(form) => newSpend(i, form)}
                            onAskSpend={setConfirmSpend}
                            onDeleteSpend={removeSpend}
                            onAskItem={(v) => setConfirmItem(v ? i.id : null)}
                            onDeleteItem={() => removeItem(i.id)}
                          />
                        ),
                      )}
                    </div>
                  ) : (
                    <p className="bud-empty">Aucune ligne. Ajoutez la première ci-dessous.</p>
                  )}
                  <form
                    className="bud-add"
                    aria-label={`Ajouter une ligne à ${c.name}`}
                    onSubmit={(e) => {
                      e.preventDefault();
                      addLine(c.id, e.currentTarget);
                    }}
                  >
                    <div className="field">
                      <label htmlFor={`bi-l-${c.id}`}>Libellé</label>
                      <input id={`bi-l-${c.id}`} name="label" maxLength={120} autoComplete="off" placeholder="Ex. cahiers" />
                    </div>
                    <div className="field amount">
                      <label htmlFor={`bi-a-${c.id}`}>Montant</label>
                      <input
                        id={`bi-a-${c.id}`}
                        name="amount"
                        inputMode="numeric"
                        placeholder="0"
                        autoComplete="off"
                        onInput={(e) => (e.currentTarget.value = formatInput(e.currentTarget.value))}
                      />
                    </div>
                    <button type="submit" className="btn bud-plus" aria-label="Ajouter la ligne">
                      +
                    </button>
                  </form>
                  {confirmCat === c.id ? (
                    <div className="danger-box bud-cat-confirm">
                      <p className="hint" style={{ color: "var(--ink)" }}>
                        Supprimer la catégorie « {c.name} » et ses {c.items.length} {plural(c.items.length, "ligne", "lignes")} ?
                      </p>
                      <div className="confirm" style={{ marginTop: 8 }}>
                        <button type="button" className="btn sm out" onClick={() => removeCategory(c.id)}>
                          Supprimer
                        </button>
                        <button type="button" className="btn sm ghost" onClick={() => setConfirmCat(null)}>
                          Annuler
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="bud-cat-actions">
                      <button type="button" onClick={() => setRenaming(c.id)}>
                        Renommer
                      </button>
                      <button type="button" onClick={() => setConfirmCat(c.id)}>
                        Supprimer la catégorie
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {creating ? (
        <form className="quick bud-newcat" onSubmit={createCategory} aria-label="Nouvelle catégorie">
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div className="field" style={{ flex: "3 1 160px" }}>
              <label htmlFor="bc-n">Nom de la catégorie</label>
              <input
                id="bc-n"
                name="name"
                maxLength={60}
                autoFocus
                autoComplete="off"
                placeholder="Ex. Fournitures"
                onKeyDown={(e) => e.key === "Escape" && setCreating(false)}
              />
            </div>
            <button className="btn" type="submit" style={{ flex: "1 0 auto", height: 44 }}>
              Créer
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="bud-addcat" onClick={() => setCreating(true)}>
          + Créer une catégorie
        </button>
      )}

      <div className="bud-totals num">
        <div>
          <span>Total prévu</span>
          <span>{fmt(total)} FCFA</span>
        </div>
        <div className="bud-t-spent">
          <span>Total dépensé</span>
          <span>{fmt(spent)} FCFA</span>
        </div>
        <div className={all.over ? "bud-t-over" : "bud-t-rest"}>
          <span>{all.over ? "Dépassement" : "Reste"}</span>
          <span>{fmt(Math.abs(all.rest))} FCFA</span>
        </div>
      </div>

      <div className="pj-end">
        <div className="confirm" style={{ flexWrap: "wrap" }}>
          <button type="button" className="btn sm ghost" onClick={duplicate}>
            Dupliquer ce budget
          </button>
        </div>
        <div className="confirm" style={{ flexWrap: "wrap" }}>
          <button type="button" className={`btn sm ${askDelete ? "out" : "ghost"}`} onClick={removeBudget}>
            {askDelete ? "Confirmer la suppression du budget" : "Supprimer ce budget"}
          </button>
          {askDelete && (
            <button type="button" className="btn sm ghost" onClick={() => setAskDelete(false)}>
              Annuler
            </button>
          )}
        </div>
      </div>

      {preview && (
        <PdfPreview
          pdfUrl={`/investissements/budgets/${view.id}/pdf`}
          filename={budgetFilename(view.name, today)}
          title={`Budget · ${view.name}`}
          onClose={() => setPreview(false)}
        />
      )}
    </div>
  );
}

const dfmt = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

/**
 * Ligne d'un budget : fermée, libellé, « dépensé / prévu », jauge (orange rosé en cas de dépassement) et
 * « Prévu X · Dépensé Y · Reste Z » ou « Dépassement de Z ». Ouverte (appui), sur fond gris clair : « Dépenses de la
 * ligne » (libellé, date, montant, corbeille avec confirmation), puis Montant, Libellé (« Dépense » par défaut), Date
 * (aujourd'hui par défaut) et « + » ; « Modifier la ligne » et « Supprimer la ligne » en bas, discrets.
 */
function ItemRow(props: {
  item: BudgetItem & { spent: number };
  open: boolean;
  today: string;
  dragging: boolean;
  confirmItem: boolean;
  confirmSpend: string | null;
  onToggle: () => void;
  onLongPress: () => void;
  onHandleDown: () => void;
  onHandleKey: (e: React.KeyboardEvent) => void;
  onAddSpend: (form: HTMLFormElement) => void;
  onAskSpend: (id: string | null) => void;
  onDeleteSpend: (id: string) => void;
  onAskItem: (v: boolean) => void;
  onDeleteItem: () => void;
}) {
  const { item: i, open, today } = props;
  const press = useRef<ReturnType<typeof setTimeout>>(undefined);
  const long = useRef(false);
  const temp = i.id.startsWith("tmp-");
  const u = usage(i.amount, i.spent);
  const clear = () => clearTimeout(press.current);
  return (
    <div className={`bud-line${open ? " open" : ""}${props.dragging ? " dragging" : ""}`} data-bitem={i.id}>
      <div
        className="bud-item"
        // Appui long sur la ligne : modification du libellé et du prévu
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button.bud-handle")) return;
          long.current = false;
          clear();
          press.current = setTimeout(() => {
            if (temp) return;
            long.current = true;
            props.onLongPress();
          }, 550);
        }}
        onPointerUp={clear}
        onPointerLeave={clear}
        onPointerCancel={clear}
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          className="bud-handle"
          aria-label={`Déplacer ${i.label} (flèches haut et bas)`}
          title="Glisser pour changer l'ordre"
          disabled={temp}
          onPointerDown={(e) => {
            e.preventDefault();
            props.onHandleDown();
          }}
          onKeyDown={props.onHandleKey}
        >
          ⋮⋮
        </button>
        <button
          type="button"
          className="bud-label"
          aria-expanded={open}
          aria-label={`${i.label} : ${fmt(i.spent)} dépensés sur ${fmt(i.amount)} FCFA prévus${u.over ? `, dépassement de ${fmt(-u.rest)}` : ""}. Afficher les dépenses de la ligne`}
          disabled={temp}
          onClick={() => !long.current && props.onToggle()}
        >
          <span className="bud-l-top">
            <b>{i.label}</b>
            <span className={`num bud-ratio${u.over ? " warn-t" : ""}`}>
              {fmt(i.spent)} / {fmt(i.amount)}
            </span>
          </span>
          <span className="lbar" aria-hidden="true">
            <i className={u.over ? "bover" : ""} style={{ width: `${u.pct}%` }} />
          </span>
          <span className="bud-l-sub num">
            {u.over ? (
              <span className="warn-t">Dépassement de {fmt(-u.rest)}</span>
            ) : (
              <>
                Prévu {fmt(i.amount)} · Dépensé {fmt(i.spent)} · Reste {fmt(u.rest)}
              </>
            )}
          </span>
        </button>
      </div>
      {open && (
        <div className="bud-spends">
          <b className="bud-sp-title">Dépenses de la ligne</b>
          {i.spends.length ? (
            <ul className="bud-sp-list">
              {sortedSpends(i).map((s) => (
                <li key={s.id} className={s.id.startsWith("tmp-") ? "fresh" : ""}>
                  {props.confirmSpend === s.id ? (
                    <>
                      <span className="meta">
                        <b>{s.label}</b>
                        <span>Supprimer cette dépense ?</span>
                      </span>
                      <span className="confirm">
                        <button type="button" className="btn sm out" autoFocus onClick={() => props.onDeleteSpend(s.id)}>
                          Supprimer
                        </button>
                        <button type="button" className="btn sm ghost" onClick={() => props.onAskSpend(null)}>
                          Annuler
                        </button>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="meta">
                        <b>{s.label}</b>
                        <span>{dfmt(s.day)}</span>
                      </span>
                      <span className="num bud-sp-amt">{fmt(s.amount)}</span>
                      <button
                        type="button"
                        className="del"
                        aria-label={`Supprimer la dépense ${s.label}, ${fmt(s.amount)} FCFA`}
                        disabled={s.id.startsWith("tmp-")}
                        onClick={() => props.onAskSpend(s.id)}
                      >
                        <IcoTrash />
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="bud-empty">Aucune dépense sur cette ligne.</p>
          )}
          <form
            className="bud-sp-add"
            aria-label={`Ajouter une dépense à ${i.label}`}
            onSubmit={(e) => {
              e.preventDefault();
              props.onAddSpend(e.currentTarget);
            }}
          >
            <div className="field amount">
              <label htmlFor={`sp-a-${i.id}`}>Montant</label>
              <input
                id={`sp-a-${i.id}`}
                name="amount"
                inputMode="numeric"
                placeholder="0"
                autoComplete="off"
                autoFocus
                onInput={(e) => (e.currentTarget.value = formatInput(e.currentTarget.value))}
              />
            </div>
            <div className="field">
              <label htmlFor={`sp-l-${i.id}`}>Libellé</label>
              <input id={`sp-l-${i.id}`} name="label" maxLength={120} autoComplete="off" placeholder="Dépense" />
            </div>
            <div className="field bud-sp-date">
              <label htmlFor={`sp-d-${i.id}`}>Date</label>
              <input id={`sp-d-${i.id}`} name="date" type="date" defaultValue={today} />
            </div>
            <button type="submit" className="btn out bud-plus" aria-label="Ajouter la dépense">
              +
            </button>
          </form>
          {props.confirmItem ? (
            <div className="bud-sp-foot">
              <span className="hint">
                Supprimer la ligne « {i.label} »{i.spends.length ? ` et ses ${i.spends.length} ${plural(i.spends.length, "dépense", "dépenses")}` : ""} ?
              </span>
              <span className="confirm">
                <button type="button" className="btn sm out" autoFocus onClick={props.onDeleteItem}>
                  Supprimer
                </button>
                <button type="button" className="btn sm ghost" onClick={() => props.onAskItem(false)}>
                  Annuler
                </button>
              </span>
            </div>
          ) : (
            <div className="bud-cat-actions bud-sp-foot">
              <button type="button" onClick={props.onLongPress}>
                Modifier la ligne
              </button>
              <button type="button" onClick={() => props.onAskItem(true)}>
                Supprimer la ligne
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Modification d'une ligne dans la page : libellé et montant prévu ; Échap pour annuler. */
function ItemEditor({ item, onSave, onCancel }: { item: BudgetItem; onSave: (label: string, amount: number) => void; onCancel: () => void }) {
  const [label, setLabel] = useState(item.label);
  const [amount, setAmount] = useState(fmt(item.amount));
  return (
    <div className="item editing">
      <form
        className="move-edit"
        aria-label={`Modifier : ${item.label}`}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onSubmit={(e) => {
          e.preventDefault();
          if (label.trim()) onSave(label.trim(), parseAmount(amount));
        }}
      >
        <div className="row">
          <div className="field" style={{ flex: "2 1 160px" }}>
            <label htmlFor={`be-l-${item.id}`}>Libellé</label>
            <input id={`be-l-${item.id}`} maxLength={120} autoFocus value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="field amount">
            <label htmlFor={`be-a-${item.id}`}>Prévu</label>
            <input id={`be-a-${item.id}`} inputMode="numeric" value={amount} onChange={(e) => setAmount(formatInput(e.target.value))} />
          </div>
        </div>
        <div className="confirm">
          <button className="btn sm" type="submit" disabled={!label.trim()}>
            Enregistrer
          </button>
          <button className="btn sm ghost" type="button" onClick={onCancel}>
            Annuler
          </button>
        </div>
      </form>
    </div>
  );
}
