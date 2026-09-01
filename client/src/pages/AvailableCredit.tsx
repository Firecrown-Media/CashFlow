import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { CreditCard as CreditCardIcon, CalendarClock, Edit2, Landmark, Plus, ShieldAlert, Trash2, X, Check } from "lucide-react";
import { Sidebar } from "@/components/Sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { ApAging, ApPaidBill, ApPartialPayment, CreditCard, CreditCardPayment, Entity, LineOfCredit, LocEntry } from "@shared/schema";
import {
  computeAvailableCreditPeriods,
  entityMatchesFilter,
  periodKeyForDate,
  resolveEntityId,
  type EntityFilter,
} from "@shared/forecast-engine";

const money = (value: number) =>
  value.toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const todayKey = () => new Date().toISOString().slice(0, 10);
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00`).getTime());
const normalizeVendorKey = (name: string) => (name || "").trim().toLowerCase().replace(/\s+/g, " ");
const billKey = (bill: Pick<ApAging, "vendorName" | "invoiceNumber">) =>
  `${normalizeVendorKey(bill.vendorName)}||${bill.invoiceNumber.trim()}`;

type CardForm = { name: string; creditLimit: string; currentBalance: string; entityId: string };
type LocForm = { name: string; creditLimit: string; entityId: string };
const emptyCard = (): CardForm => ({ name: "", creditLimit: "", currentBalance: "", entityId: "" });
const emptyLoc = (): LocForm => ({ name: "", creditLimit: "", entityId: "" });

export default function AvailableCredit() {
  const { toast } = useToast();
  const [selectedEntity, setSelectedEntity] = useState<"all" | number>("all");
  const [mode, setMode] = useState<"weekly" | "monthly">("weekly");
  const [cardForm, setCardForm] = useState<CardForm>(emptyCard);
  const [editingCardId, setEditingCardId] = useState<number | null>(null);
  const [editCard, setEditCard] = useState<CardForm>(emptyCard);
  const [paymentCardId, setPaymentCardId] = useState<number | null>(null);
  const [paymentDate, setPaymentDate] = useState(todayKey);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentNote, setPaymentNote] = useState("");
  const [paymentMustPay, setPaymentMustPay] = useState(false);
  const [locForm, setLocForm] = useState<LocForm>(emptyLoc);
  const [editingLocId, setEditingLocId] = useState<number | null>(null);
  const [editLoc, setEditLoc] = useState<LocForm>(emptyLoc);
  const [ledgerLocId, setLedgerLocId] = useState<number | null>(null);
  const [entryDate, setEntryDate] = useState(todayKey);
  const [entryAmount, setEntryAmount] = useState("");
  const [entryType, setEntryType] = useState<"draw" | "repayment">("draw");
  const [entryNote, setEntryNote] = useState("");

  const entitiesQuery = useQuery<Entity[]>({ queryKey: ["/api/entities"] });
  const cardsQuery = useQuery<CreditCard[]>({ queryKey: ["/api/credit-cards"] });
  const paymentsQuery = useQuery<CreditCardPayment[]>({ queryKey: ["/api/credit-card-payments"] });
  const apQuery = useQuery<ApAging[]>({ queryKey: ["/api/ap-aging"] });
  const paidQuery = useQuery<ApPaidBill[]>({ queryKey: ["/api/ap-paid"] });
  const partialQuery = useQuery<ApPartialPayment[]>({ queryKey: ["/api/ap-partial"] });
  const locsQuery = useQuery<LineOfCredit[]>({ queryKey: ["/api/lines-of-credit"] });
  const entriesQuery = useQuery<LocEntry[]>({ queryKey: ["/api/loc-entries"] });

  const entities = entitiesQuery.data || [];
  const activeEntities = useMemo(
    () => entities.filter((entity) => entity.active).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    [entities],
  );
  const defaultEntityId = useMemo(
    () => entities.find((entity) => entity.isDefault)?.id ?? entities[0]?.id ?? 0,
    [entities],
  );
  const entityName = (entityId: number | null | undefined) =>
    entities.find((entity) => entity.id === resolveEntityId(entityId, defaultEntityId))?.name || "Unknown entity";
  const entityFilter: EntityFilter = selectedEntity;
  const cards = useMemo(
    () => (cardsQuery.data || []).filter((card) => entityMatchesFilter(card.entityId, entityFilter, defaultEntityId)),
    [cardsQuery.data, entityFilter, defaultEntityId],
  );
  const locs = useMemo(
    () => (locsQuery.data || []).filter((loc) => entityMatchesFilter(loc.entityId, entityFilter, defaultEntityId)),
    [locsQuery.data, entityFilter, defaultEntityId],
  );
  const cardIds = useMemo(() => new Set(cards.map((card) => card.id)), [cards]);
  const locIds = useMemo(() => new Set(locs.map((loc) => loc.id)), [locs]);
  const payments = useMemo(
    () => (paymentsQuery.data || []).filter((payment) => cardIds.has(payment.creditCardId)),
    [paymentsQuery.data, cardIds],
  );
  const locEntries = useMemo(
    () => (entriesQuery.data || []).filter((entry) => locIds.has(entry.locId)),
    [entriesQuery.data, locIds],
  );
  const paidSet = useMemo(
    () => new Set((paidQuery.data || []).map((bill) => `${normalizeVendorKey(bill.vendorName)}||${bill.invoiceNumber.trim()}`)),
    [paidQuery.data],
  );
  const partialMap = useMemo(() => {
    const map = new Map<string, number>();
    (partialQuery.data || []).forEach((partial) => {
      map.set(`${normalizeVendorKey(partial.vendorName)}||${partial.invoiceNumber.trim()}`, Number(partial.amountPaid) || 0);
    });
    return map;
  }, [partialQuery.data]);
  const charges = useMemo(
    () => (apQuery.data || [])
      .filter((bill) => bill.creditCardId != null && cardIds.has(bill.creditCardId) && !paidSet.has(billKey(bill)))
      .map((bill) => {
        const remaining = Math.max(0, Math.round((Number(bill.amount) - (partialMap.get(billKey(bill)) || 0)) * 100) / 100);
        return {
          creditCardId: bill.creditCardId,
          amount: remaining,
          date: String(bill.overridePayDate || bill.dueDate),
        };
      })
      .filter((charge) => charge.amount > 0),
    [apQuery.data, cardIds, paidSet, partialMap],
  );

  const periodKeys = useMemo(() => {
    const count = mode === "weekly" ? 13 : 12;
    const cursor = new Date();
    const keys: string[] = [];
    for (let i = 0; i < count; i += 1) {
      keys.push(periodKeyForDate(cursor, mode));
      if (mode === "weekly") cursor.setDate(cursor.getDate() + 7);
      else cursor.setMonth(cursor.getMonth() + 1);
    }
    return keys;
  }, [mode]);
  const projectedPayments = useMemo(
    () => payments.map((payment) => ({
      creditCardId: payment.creditCardId,
      amount: payment.amount,
      payDate: payment.payDate instanceof Date ? payment.payDate.toISOString() : String(payment.payDate),
      paid: payment.paid,
    })),
    [payments],
  );
  const timeline = useMemo(
    () => computeAvailableCreditPeriods({ mode, periodKeys, cards, charges, payments: projectedPayments, locs, locEntries }),
    [mode, periodKeys, cards, charges, projectedPayments, locs, locEntries],
  );

  const cardRows = useMemo(() => cards.map((card) => {
    const assigned = charges.filter((charge) => charge.creditCardId === card.id);
    const chargedTotal = assigned.reduce((sum, charge) => sum + Number(charge.amount), 0);
    const scheduled = payments
      .filter((payment) => payment.creditCardId === card.id && !payment.paid)
      .reduce((sum, payment) => sum + Number(payment.amount), 0);
    const projected = Math.max(0, Number(card.currentBalance) + chargedTotal - scheduled);
    return { card, count: assigned.length, chargedTotal, scheduled, projected, available: Number(card.creditLimit) - projected };
  }), [cards, charges, payments]);
  const locRows = useMemo(() => locs.map((loc) => {
    const drawn = Math.max(0, locEntries
      .filter((entry) => entry.locId === loc.id)
      .reduce((sum, entry) => sum + Number(entry.amount) * (entry.type === "repayment" ? -1 : 1), 0));
    return { loc, drawn, available: Number(loc.creditLimit) - drawn };
  }), [locs, locEntries]);
  const totalLimit = cards.reduce((sum, card) => sum + Number(card.creditLimit), 0)
    + locs.reduce((sum, loc) => sum + Number(loc.creditLimit), 0);
  const current = timeline[0] || { cardAvailable: 0, locAvailable: 0, totalAvailable: 0 };
  const paymentCard = cards.find((card) => card.id === paymentCardId) || null;
  const ledgerLoc = locs.find((loc) => loc.id === ledgerLocId) || null;
  const loading = [entitiesQuery, cardsQuery, paymentsQuery, apQuery, paidQuery, partialQuery, locsQuery, entriesQuery].some((query) => query.isLoading);

  const entityForWrite = (value: string) => {
    const id = Number(value || defaultEntityId);
    return id === defaultEntityId ? null : id;
  };
  const showError = (title: string) => (error: Error) =>
    toast({ title, description: error.message, variant: "destructive" });
  const validateMoneyForm = (name: string, limit: string, balance?: string) => {
    if (!name.trim() || !Number.isFinite(Number(limit)) || Number(limit) < 0 || (balance != null && (!Number.isFinite(Number(balance)) || Number(balance) < 0))) {
      toast({ title: "Enter a name and valid non-negative amounts", variant: "destructive" });
      return false;
    }
    return true;
  };

  const createCard = useMutation({
    mutationFn: async (form: CardForm) => (await apiRequest("POST", "/api/credit-cards", {
      name: form.name.trim(), creditLimit: form.creditLimit, currentBalance: form.currentBalance || "0", entityId: entityForWrite(form.entityId),
    })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/credit-cards"] }); setCardForm(emptyCard()); toast({ title: "Credit card added" }); },
    onError: showError("Failed to add card"),
  });
  const updateCard = useMutation({
    mutationFn: async ({ id, form }: { id: number; form: CardForm }) => (await apiRequest("PATCH", `/api/credit-cards/${id}`, {
      name: form.name.trim(), creditLimit: form.creditLimit, currentBalance: form.currentBalance || "0", entityId: entityForWrite(form.entityId),
    })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/credit-cards"] }); setEditingCardId(null); toast({ title: "Credit card updated" }); },
    onError: showError("Failed to update card"),
  });
  const deleteCard = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/credit-cards/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/credit-cards"] }); queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] }); toast({ title: "Credit card removed" }); },
    onError: showError("Failed to remove card"),
  });
  const createPayment = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/credit-card-payments", {
      creditCardId: paymentCardId, payDate: paymentDate, amount: paymentAmount, note: paymentNote.trim() || undefined, mustPay: paymentMustPay,
    })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/credit-card-payments"] }); setPaymentAmount(""); setPaymentNote(""); setPaymentMustPay(false); toast({ title: "Scheduled payment added" }); },
    onError: showError("Failed to add payment"),
  });
  const togglePayment = useMutation({
    mutationFn: async ({ id, paid }: { id: number; paid: boolean }) => apiRequest("PATCH", `/api/credit-card-payments/${id}/paid`, { paid }),
    onSuccess: (_data, vars) => { queryClient.invalidateQueries({ queryKey: ["/api/credit-card-payments"] }); toast({ title: vars.paid ? "Payment marked as paid" : "Payment marked as unpaid" }); },
    onError: showError("Failed to update payment"),
  });
  const deletePayment = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/credit-card-payments/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/credit-card-payments"] }); toast({ title: "Scheduled payment removed" }); },
    onError: showError("Failed to remove payment"),
  });
  const createLoc = useMutation({
    mutationFn: async (form: LocForm) => (await apiRequest("POST", "/api/lines-of-credit", {
      name: form.name.trim(), creditLimit: form.creditLimit, entityId: entityForWrite(form.entityId),
    })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/lines-of-credit"] }); setLocForm(emptyLoc()); toast({ title: "Line of credit added" }); },
    onError: showError("Failed to add line of credit"),
  });
  const updateLoc = useMutation({
    mutationFn: async ({ id, form }: { id: number; form: LocForm }) => (await apiRequest("PATCH", `/api/lines-of-credit/${id}`, {
      name: form.name.trim(), creditLimit: form.creditLimit, entityId: entityForWrite(form.entityId),
    })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/lines-of-credit"] }); setEditingLocId(null); toast({ title: "Line of credit updated" }); },
    onError: showError("Failed to update line of credit"),
  });
  const deleteLoc = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/lines-of-credit/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/lines-of-credit"] }); queryClient.invalidateQueries({ queryKey: ["/api/loc-entries"] }); toast({ title: "Line of credit removed" }); },
    onError: showError("Failed to remove line of credit"),
  });
  const createEntry = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/loc-entries", {
      locId: ledgerLocId, date: entryDate, amount: entryAmount, type: entryType, note: entryNote.trim() || undefined,
    })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/loc-entries"] }); setEntryAmount(""); setEntryNote(""); toast({ title: entryType === "draw" ? "Draw recorded" : "Repayment recorded" }); },
    onError: showError("Failed to add entry"),
  });
  const deleteEntry = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/loc-entries/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/loc-entries"] }); toast({ title: "Ledger entry removed" }); },
    onError: showError("Failed to remove entry"),
  });

  const entitySelect = (value: string, onChange: (value: string) => void, testId: string) => (
    <Select value={value || String(defaultEntityId)} onValueChange={onChange}>
      <SelectTrigger data-testid={testId}><SelectValue placeholder="Entity" /></SelectTrigger>
      <SelectContent>{activeEntities.map((entity) => <SelectItem key={entity.id} value={String(entity.id)}>{entity.name}</SelectItem>)}</SelectContent>
    </Select>
  );

  return (
    <div className="flex min-h-screen bg-background">
      <Sidebar />
      <main className="flex-1 ml-64 p-4 md:p-8 space-y-6 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight flex items-center gap-3" data-testid="text-page-title">
              <CreditCardIcon className="w-8 h-8 text-primary" /> Available Credit
            </h1>
            <p className="text-muted-foreground mt-1">Manage borrowing facilities and forecast available capacity.</p>
          </div>
          <div className="w-full sm:w-56">
            <Label className="text-xs text-muted-foreground">Entity</Label>
            <Select value={String(selectedEntity)} onValueChange={(value) => setSelectedEntity(value === "all" ? "all" : Number(value))}>
              <SelectTrigger data-testid="select-available-credit-entity"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All entities</SelectItem>
                {activeEntities.map((entity) => <SelectItem key={entity.id} value={String(entity.id)}>{entity.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        {loading ? <p className="text-muted-foreground" data-testid="text-available-credit-loading">Loading available credit…</p> : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Card data-testid="card-total-credit-limit"><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Total Credit Limit</CardTitle></CardHeader><CardContent><p className="text-2xl font-bold" data-testid="text-total-credit-limit">{money(totalLimit)}</p></CardContent></Card>
              <Card data-testid="card-current-available"><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Current Available</CardTitle></CardHeader><CardContent><p className={`text-2xl font-bold ${current.totalAvailable < 0 ? "text-destructive" : "text-green-600"}`} data-testid="text-current-available">{money(current.totalAvailable)}</p></CardContent></Card>
              <Card data-testid="card-available-split"><CardHeader className="pb-2"><CardTitle className="text-sm text-muted-foreground">Available by Type</CardTitle></CardHeader><CardContent className="flex justify-between gap-4"><div><p className="text-xs text-muted-foreground">Cards</p><p className={current.cardAvailable < 0 ? "font-semibold text-destructive" : "font-semibold"} data-testid="text-card-available-summary">{money(current.cardAvailable)}</p></div><div><p className="text-xs text-muted-foreground">Lines of Credit</p><p className={current.locAvailable < 0 ? "font-semibold text-destructive" : "font-semibold"} data-testid="text-loc-available-summary">{money(current.locAvailable)}</p></div></CardContent></Card>
            </div>

            <Card data-testid="card-credit-cards-section">
              <CardHeader><CardTitle className="flex items-center gap-2"><CreditCardIcon className="w-5 h-5" /> Credit Cards</CardTitle><CardDescription>Assigned unpaid bills consume capacity; scheduled unpaid paydowns restore it.</CardDescription></CardHeader>
              <CardContent className="space-y-5">
                {cardRows.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="text-no-credit-cards">No credit cards for this entity.</p> : (
                  <div className="overflow-x-auto"><Table>
                    <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Entity</TableHead><TableHead className="text-right">Limit</TableHead><TableHead className="text-right">Current Balance</TableHead><TableHead className="text-right">Assigned Charges</TableHead><TableHead className="text-right">Paydowns</TableHead><TableHead className="text-right">Projected Balance</TableHead><TableHead className="text-right">Available</TableHead><TableHead /></TableRow></TableHeader>
                    <TableBody>{cardRows.map(({ card, count, chargedTotal, scheduled, projected, available }) => (
                      <TableRow key={card.id} data-testid={`row-credit-card-${card.id}`}>
                        {editingCardId === card.id ? <>
                          <TableCell><Input value={editCard.name} onChange={(e) => setEditCard({ ...editCard, name: e.target.value })} data-testid={`input-edit-card-name-${card.id}`} /></TableCell>
                          <TableCell>{entitySelect(editCard.entityId, (entityId) => setEditCard({ ...editCard, entityId }), `select-edit-card-entity-${card.id}`)}</TableCell>
                          <TableCell><Input type="number" min="0" value={editCard.creditLimit} onChange={(e) => setEditCard({ ...editCard, creditLimit: e.target.value })} data-testid={`input-edit-card-limit-${card.id}`} /></TableCell>
                          <TableCell><Input type="number" min="0" value={editCard.currentBalance} onChange={(e) => setEditCard({ ...editCard, currentBalance: e.target.value })} data-testid={`input-edit-card-balance-${card.id}`} /></TableCell>
                          <TableCell colSpan={4} />
                          <TableCell className="whitespace-nowrap"><Button size="icon" variant="ghost" onClick={() => validateMoneyForm(editCard.name, editCard.creditLimit, editCard.currentBalance) && updateCard.mutate({ id: card.id, form: editCard })} data-testid={`button-save-card-${card.id}`}><Check className="w-4 h-4" /></Button><Button size="icon" variant="ghost" onClick={() => setEditingCardId(null)} data-testid={`button-cancel-card-${card.id}`}><X className="w-4 h-4" /></Button></TableCell>
                        </> : <>
                          <TableCell className="font-medium">{card.name}</TableCell><TableCell className="whitespace-nowrap text-muted-foreground" data-testid={`text-card-entity-${card.id}`}>{entityName(card.entityId)}</TableCell><TableCell className="text-right">{money(Number(card.creditLimit))}</TableCell><TableCell className="text-right">{money(Number(card.currentBalance))}</TableCell><TableCell className="text-right">{money(chargedTotal)} <span className="text-xs text-muted-foreground">({count})</span></TableCell><TableCell className="text-right text-green-600">{money(scheduled)}</TableCell><TableCell className="text-right">{money(projected)}</TableCell><TableCell className={`text-right font-semibold ${available < 0 ? "text-destructive" : "text-green-600"}`} data-testid={`text-card-available-${card.id}`}>{money(available)}</TableCell>
                          <TableCell className="whitespace-nowrap"><Button size="icon" variant="ghost" onClick={() => setPaymentCardId(card.id)} data-testid={`button-manage-payments-${card.id}`} title="Manage payments"><CalendarClock className="w-4 h-4" /></Button><Button size="icon" variant="ghost" onClick={() => { setEditingCardId(card.id); setEditCard({ name: card.name, creditLimit: String(card.creditLimit), currentBalance: String(card.currentBalance), entityId: String(resolveEntityId(card.entityId, defaultEntityId)) }); }} data-testid={`button-edit-card-${card.id}`}><Edit2 className="w-4 h-4" /></Button><Button size="icon" variant="ghost" className="text-destructive" onClick={() => deleteCard.mutate(card.id)} data-testid={`button-delete-card-${card.id}`}><Trash2 className="w-4 h-4" /></Button></TableCell>
                        </>}
                      </TableRow>
                    ))}</TableBody>
                  </Table></div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
                  <div><Label>Card name</Label><Input value={cardForm.name} onChange={(e) => setCardForm({ ...cardForm, name: e.target.value })} data-testid="input-new-card-name" /></div>
                  <div><Label>Credit limit</Label><Input type="number" min="0" step="0.01" value={cardForm.creditLimit} onChange={(e) => setCardForm({ ...cardForm, creditLimit: e.target.value })} data-testid="input-new-card-limit" /></div>
                  <div><Label>Current balance</Label><Input type="number" min="0" step="0.01" value={cardForm.currentBalance} onChange={(e) => setCardForm({ ...cardForm, currentBalance: e.target.value })} data-testid="input-new-card-balance" /></div>
                  <div><Label>Entity</Label>{entitySelect(cardForm.entityId, (entityId) => setCardForm({ ...cardForm, entityId }), "select-new-card-entity")}</div>
                  <Button onClick={() => validateMoneyForm(cardForm.name, cardForm.creditLimit, cardForm.currentBalance || "0") && createCard.mutate(cardForm)} disabled={createCard.isPending} data-testid="button-add-card"><Plus className="w-4 h-4 mr-1" /> Add card</Button>
                </div>
              </CardContent>
            </Card>

            <Card data-testid="card-lines-of-credit-section">
              <CardHeader><CardTitle className="flex items-center gap-2"><Landmark className="w-5 h-5" /> Lines of Credit</CardTitle><CardDescription>Track dated draws and repayments for each revolving facility.</CardDescription></CardHeader>
              <CardContent className="space-y-5">
                {locRows.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="text-no-lines-of-credit">No lines of credit for this entity.</p> : (
                  <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Entity</TableHead><TableHead className="text-right">Limit</TableHead><TableHead className="text-right">Drawn</TableHead><TableHead className="text-right">Available</TableHead><TableHead /></TableRow></TableHeader>
                    <TableBody>{locRows.map(({ loc, drawn, available }) => <TableRow key={loc.id} data-testid={`row-line-of-credit-${loc.id}`}>
                      {editingLocId === loc.id ? <>
                        <TableCell><Input value={editLoc.name} onChange={(e) => setEditLoc({ ...editLoc, name: e.target.value })} data-testid={`input-edit-loc-name-${loc.id}`} /></TableCell>
                        <TableCell>{entitySelect(editLoc.entityId, (entityId) => setEditLoc({ ...editLoc, entityId }), `select-edit-loc-entity-${loc.id}`)}</TableCell>
                        <TableCell><Input type="number" min="0" value={editLoc.creditLimit} onChange={(e) => setEditLoc({ ...editLoc, creditLimit: e.target.value })} data-testid={`input-edit-loc-limit-${loc.id}`} /></TableCell>
                        <TableCell colSpan={2} />
                        <TableCell className="whitespace-nowrap"><Button size="icon" variant="ghost" onClick={() => validateMoneyForm(editLoc.name, editLoc.creditLimit) && updateLoc.mutate({ id: loc.id, form: editLoc })} data-testid={`button-save-loc-${loc.id}`}><Check className="w-4 h-4" /></Button><Button size="icon" variant="ghost" onClick={() => setEditingLocId(null)} data-testid={`button-cancel-loc-${loc.id}`}><X className="w-4 h-4" /></Button></TableCell>
                      </> : <>
                        <TableCell className="font-medium">{loc.name}</TableCell><TableCell className="whitespace-nowrap text-muted-foreground" data-testid={`text-loc-entity-${loc.id}`}>{entityName(loc.entityId)}</TableCell><TableCell className="text-right">{money(Number(loc.creditLimit))}</TableCell><TableCell className="text-right">{money(drawn)}</TableCell><TableCell className={`text-right font-semibold ${available < 0 ? "text-destructive" : "text-green-600"}`} data-testid={`text-loc-available-${loc.id}`}>{money(available)}</TableCell>
                        <TableCell className="whitespace-nowrap"><Button size="sm" variant="ghost" onClick={() => setLedgerLocId(loc.id)} data-testid={`button-manage-ledger-${loc.id}`}>Ledger</Button><Button size="icon" variant="ghost" onClick={() => { setEditingLocId(loc.id); setEditLoc({ name: loc.name, creditLimit: String(loc.creditLimit), entityId: String(resolveEntityId(loc.entityId, defaultEntityId)) }); }} data-testid={`button-edit-loc-${loc.id}`}><Edit2 className="w-4 h-4" /></Button><Button size="icon" variant="ghost" className="text-destructive" onClick={() => deleteLoc.mutate(loc.id)} data-testid={`button-delete-loc-${loc.id}`}><Trash2 className="w-4 h-4" /></Button></TableCell>
                      </>}
                    </TableRow>)}</TableBody>
                  </Table></div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                  <div><Label>Facility name</Label><Input value={locForm.name} onChange={(e) => setLocForm({ ...locForm, name: e.target.value })} data-testid="input-new-loc-name" /></div>
                  <div><Label>Credit limit</Label><Input type="number" min="0" step="0.01" value={locForm.creditLimit} onChange={(e) => setLocForm({ ...locForm, creditLimit: e.target.value })} data-testid="input-new-loc-limit" /></div>
                  <div><Label>Entity</Label>{entitySelect(locForm.entityId, (entityId) => setLocForm({ ...locForm, entityId }), "select-new-loc-entity")}</div>
                  <Button onClick={() => validateMoneyForm(locForm.name, locForm.creditLimit) && createLoc.mutate(locForm)} disabled={createLoc.isPending} data-testid="button-add-loc"><Plus className="w-4 h-4 mr-1" /> Add facility</Button>
                </div>
              </CardContent>
            </Card>

            <Card data-testid="card-availability-timeline">
              <CardHeader className="flex-row items-center justify-between gap-4"><div><CardTitle>Availability Timeline</CardTitle><CardDescription>Projected credit after charges, paydowns, draws, and repayments.</CardDescription></div><div className="flex rounded-md border p-1"><Button size="sm" variant={mode === "weekly" ? "default" : "ghost"} onClick={() => setMode("weekly")} data-testid="button-timeline-weekly">Weekly</Button><Button size="sm" variant={mode === "monthly" ? "default" : "ghost"} onClick={() => setMode("monthly")} data-testid="button-timeline-monthly">Monthly</Button></div></CardHeader>
              <CardContent><div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Period</TableHead><TableHead className="text-right">Card Available</TableHead><TableHead className="text-right">LOC Available</TableHead><TableHead className="text-right">Total Available</TableHead></TableRow></TableHeader><TableBody>
                {timeline.map((period) => <TableRow key={period.key} data-testid={`row-availability-${period.key}`}><TableCell className="font-medium">{mode === "weekly" ? `Week of ${format(new Date(`${period.key}T00:00:00`), "MMM d, yyyy")}` : format(new Date(`${period.key}-01T00:00:00`), "MMMM yyyy")}</TableCell><TableCell className={`text-right ${period.cardAvailable < 0 ? "text-destructive" : ""}`}>{money(period.cardAvailable)}</TableCell><TableCell className={`text-right ${period.locAvailable < 0 ? "text-destructive" : ""}`}>{money(period.locAvailable)}</TableCell><TableCell className={`text-right font-semibold ${period.totalAvailable < 0 ? "text-destructive" : ""}`} data-testid={`text-total-available-${period.key}`}>{money(period.totalAvailable)}</TableCell></TableRow>)}
              </TableBody></Table></div></CardContent>
            </Card>
          </>
        )}
      </main>

      <Dialog open={paymentCardId != null} onOpenChange={(open) => !open && setPaymentCardId(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto" data-testid="dialog-card-payments">
          <DialogHeader><DialogTitle>{paymentCard?.name} — Payment Schedule</DialogTitle></DialogHeader>
          {paymentCard && <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
              <div><Label>Payment date</Label><Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} data-testid="input-payment-date" /></div>
              <div><Label>Amount</Label><Input type="number" min="0" step="0.01" value={paymentAmount} onChange={(e) => setPaymentAmount(e.target.value)} data-testid="input-payment-amount" /></div>
              <div><Label>Note</Label><Input value={paymentNote} onChange={(e) => setPaymentNote(e.target.value)} data-testid="input-payment-note" /></div>
              <div className="flex gap-2 items-center pb-2"><Checkbox checked={paymentMustPay} onCheckedChange={(checked) => setPaymentMustPay(checked === true)} data-testid="checkbox-payment-must-pay" /><ShieldAlert className="w-4 h-4 text-amber-600" /><Label>Must pay</Label></div>
              <Button onClick={() => { if (!validDate(paymentDate) || Number(paymentAmount) <= 0) return toast({ title: "Enter a valid date and positive amount", variant: "destructive" }); createPayment.mutate(); }} disabled={createPayment.isPending} data-testid="button-add-payment"><Plus className="w-4 h-4 mr-1" /> Add</Button>
            </div>
            {(payments.filter((payment) => payment.creditCardId === paymentCard.id)).length === 0 ? <p className="text-sm text-muted-foreground" data-testid="text-no-payments">No payments scheduled yet.</p> : <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Date</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Note</TableHead><TableHead /></TableRow></TableHeader><TableBody>
              {payments.filter((payment) => payment.creditCardId === paymentCard.id).sort((a, b) => String(a.payDate).localeCompare(String(b.payDate))).map((payment) => <TableRow key={payment.id} data-testid={`row-payment-${payment.id}`}><TableCell>{format(new Date(payment.payDate), "MMM d, yyyy")}</TableCell><TableCell className="text-right">{money(Number(payment.amount))}</TableCell><TableCell>{payment.note || "—"} {payment.paid && <Badge variant="outline">Paid</Badge>} {payment.mustPay && <Badge variant="outline">Must Pay</Badge>}</TableCell><TableCell className="text-right whitespace-nowrap"><Button size="sm" variant="ghost" onClick={() => togglePayment.mutate({ id: payment.id, paid: !payment.paid })} data-testid={`button-toggle-payment-${payment.id}`}>{payment.paid ? "Mark unpaid" : "Mark paid"}</Button><Button size="icon" variant="ghost" className="text-destructive" onClick={() => deletePayment.mutate(payment.id)} data-testid={`button-delete-payment-${payment.id}`}><Trash2 className="w-4 h-4" /></Button></TableCell></TableRow>)}
            </TableBody></Table></div>}
          </div>}
        </DialogContent>
      </Dialog>

      <Dialog open={ledgerLocId != null} onOpenChange={(open) => !open && setLedgerLocId(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto" data-testid="dialog-loc-ledger">
          <DialogHeader><DialogTitle>{ledgerLoc?.name} — Ledger</DialogTitle></DialogHeader>
          {ledgerLoc && <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
              <div><Label>Type</Label><Select value={entryType} onValueChange={(value) => setEntryType(value as "draw" | "repayment")}><SelectTrigger data-testid="select-entry-type"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="draw">Draw</SelectItem><SelectItem value="repayment">Repayment</SelectItem></SelectContent></Select></div>
              <div><Label>Date</Label><Input type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} data-testid="input-entry-date" /></div>
              <div><Label>Amount</Label><Input type="number" min="0" step="0.01" value={entryAmount} onChange={(e) => setEntryAmount(e.target.value)} data-testid="input-entry-amount" /></div>
              <div><Label>Note</Label><Input value={entryNote} onChange={(e) => setEntryNote(e.target.value)} data-testid="input-entry-note" /></div>
              <Button onClick={() => { if (!validDate(entryDate) || Number(entryAmount) <= 0) return toast({ title: "Enter a valid YYYY-MM-DD date and positive amount", variant: "destructive" }); createEntry.mutate(); }} disabled={createEntry.isPending} data-testid="button-add-entry"><Plus className="w-4 h-4 mr-1" /> Add</Button>
            </div>
            {locEntries.filter((entry) => entry.locId === ledgerLoc.id).length === 0 ? <p className="text-sm text-muted-foreground" data-testid="text-no-loc-entries">No ledger entries yet.</p> : <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Type</TableHead><TableHead>Note</TableHead><TableHead className="text-right">Amount</TableHead><TableHead /></TableRow></TableHeader><TableBody>
              {locEntries.filter((entry) => entry.locId === ledgerLoc.id).sort((a, b) => b.date.localeCompare(a.date)).map((entry) => <TableRow key={entry.id} data-testid={`row-loc-entry-${entry.id}`}><TableCell>{format(new Date(`${entry.date}T00:00:00`), "MMM d, yyyy")}</TableCell><TableCell><Badge variant="outline">{entry.type === "repayment" ? "Repayment" : "Draw"}</Badge></TableCell><TableCell>{entry.note || "—"}</TableCell><TableCell className={`text-right ${entry.type === "repayment" ? "text-green-600" : ""}`}>{entry.type === "repayment" ? "−" : ""}{money(Number(entry.amount))}</TableCell><TableCell><Button size="icon" variant="ghost" className="text-destructive" onClick={() => deleteEntry.mutate(entry.id)} data-testid={`button-delete-entry-${entry.id}`}><Trash2 className="w-4 h-4" /></Button></TableCell></TableRow>)}
            </TableBody></Table></div>}
          </div>}
        </DialogContent>
      </Dialog>
    </div>
  );
}