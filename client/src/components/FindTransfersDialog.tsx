import { useMemo, useState, useEffect } from "react";
import { format } from "date-fns";
import { Loader2, AlertCircle, ArrowLeftRight, ArrowDown, ArrowUp } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { useTransactions } from "@/hooks/use-transactions";
import { useCategories } from "@/hooks/use-categories";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { api } from "@shared/routes";
import { useQuery } from "@tanstack/react-query";
import type { Transaction, Category, Subsidiary } from "@shared/schema";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface FindTransfersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface TransferPair {
  key: string;
  date: string;
  amount: string;
  outflow: Transaction;
  inflow: Transaction;
  alreadyMatched: boolean;
  eitherSideInternal: boolean;
}

const INTERNAL_CATEGORY_NAMES = new Set(["internal", "ownersloan"]);

function normalizeCategoryName(name: string): string {
  return name.toLowerCase().replace(/[\s'\-_]+/g, "");
}

function normalizeAmount(a: string | number | null | undefined): string {
  const n = Number(a ?? 0);
  return Math.abs(n).toFixed(2);
}

function normalizeDate(d: string | Date | null | undefined): string {
  if (!d) return "";
  try {
    return format(new Date(d), "yyyy-MM-dd");
  } catch {
    return String(d);
  }
}

export function FindTransfersDialog({ open, onOpenChange }: FindTransfersDialogProps) {
  const { data: transactions, isLoading, error: loadError } = useTransactions();
  const { data: categories } = useCategories();
  const { data: subsidiaries } = useQuery<Subsidiary[]>({ queryKey: ["/api/subsidiaries"] });
  const { toast } = useToast();
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [targetCategoryId, setTargetCategoryId] = useState<string>("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  const categoriesById = useMemo(() => {
    const m = new Map<number, Category>();
    for (const c of categories ?? []) m.set(c.id, c);
    return m;
  }, [categories]);

  const subsidiariesById = useMemo(() => {
    const m = new Map<number, Subsidiary>();
    for (const s of subsidiaries ?? []) m.set(s.id, s);
    return m;
  }, [subsidiaries]);

  const internalCategoryIds = useMemo(() => {
    const ids = new Set<number>();
    for (const c of categories ?? []) {
      if (INTERNAL_CATEGORY_NAMES.has(normalizeCategoryName(c.name))) ids.add(c.id);
    }
    return ids;
  }, [categories]);

  const pairs = useMemo<TransferPair[]>(() => {
    if (!transactions || transactions.length === 0) return [];
    const buckets = new Map<string, { positives: Transaction[]; negatives: Transaction[] }>();
    for (const t of transactions) {
      const n = Number(t.amount);
      if (!Number.isFinite(n) || n === 0) continue;
      const key = `${normalizeDate(t.date)}|${normalizeAmount(t.amount)}`;
      if (!buckets.has(key)) buckets.set(key, { positives: [], negatives: [] });
      const bucket = buckets.get(key)!;
      if (n > 0) bucket.positives.push(t);
      else bucket.negatives.push(t);
    }

    const out: TransferPair[] = [];
    for (const [key, { positives, negatives }] of buckets.entries()) {
      if (positives.length === 0 || negatives.length === 0) continue;
      const sortedPos = [...positives].sort((a, b) => a.id - b.id);
      const sortedNeg = [...negatives].sort((a, b) => a.id - b.id);
      const count = Math.min(sortedPos.length, sortedNeg.length);
      for (let i = 0; i < count; i++) {
        const inflow = sortedPos[i];
        const outflow = sortedNeg[i];
        const inflowInternal = inflow.categoryId != null && internalCategoryIds.has(inflow.categoryId);
        const outflowInternal = outflow.categoryId != null && internalCategoryIds.has(outflow.categoryId);
        const alreadyMatched =
          inflowInternal &&
          outflowInternal &&
          inflow.categoryId === outflow.categoryId;
        out.push({
          key: `${key}|${outflow.id}|${inflow.id}`,
          date: normalizeDate(inflow.date),
          amount: normalizeAmount(inflow.amount),
          outflow,
          inflow,
          alreadyMatched,
          eitherSideInternal: inflowInternal || outflowInternal,
        });
      }
    }

    out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return out;
  }, [transactions, internalCategoryIds]);

  // Default category dropdown to existing "internal" category if available.
  useEffect(() => {
    if (!open) return;
    if (targetCategoryId) return;
    const internal = (categories ?? []).find((c) =>
      INTERNAL_CATEGORY_NAMES.has(normalizeCategoryName(c.name)),
    );
    if (internal) setTargetCategoryId(String(internal.id));
    else if (categories && categories.length > 0) setTargetCategoryId(String(categories[0].id));
  }, [open, categories, targetCategoryId]);

  // Pre-select pairs only when neither side is already in an internal/owners-loan category.
  useEffect(() => {
    if (!open) return;
    const initial = new Set<string>();
    for (const p of pairs) {
      if (!p.eitherSideInternal) initial.add(p.key);
    }
    setSelectedKeys(initial);
  }, [open, pairs]);

  const togglePair = (key: string, checked: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const selectAll = () => setSelectedKeys(new Set(pairs.map((p) => p.key)));
  const clearSelection = () => setSelectedKeys(new Set());

  const idsToUpdate = useMemo(() => {
    const ids: number[] = [];
    for (const p of pairs) {
      if (selectedKeys.has(p.key)) {
        ids.push(p.outflow.id, p.inflow.id);
      }
    }
    return ids;
  }, [pairs, selectedKeys]);

  const updateMutation = useMutation({
    mutationFn: () =>
      apiRequest("PATCH", "/api/transactions/batch/update", {
        ids: idsToUpdate,
        categoryId: Number(targetCategoryId),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
      const pairCount = selectedKeys.size;
      toast({
        title: "Transfers categorized",
        description: `Updated ${idsToUpdate.length} transactions across ${pairCount} pair${pairCount === 1 ? "" : "s"}.`,
      });
      setSelectedKeys(new Set());
      setConfirmOpen(false);
      onOpenChange(false);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update transfers",
        variant: "destructive",
      });
    },
  });

  const selectedCategoryName =
    categoriesById.get(Number(targetCategoryId))?.name ?? "selected category";

  const unmatchedCount = pairs.filter((p) => !p.eitherSideInternal).length;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-5xl max-h-[85vh] flex flex-col" data-testid="dialog-find-transfers">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ArrowLeftRight className="w-5 h-5" />
              Find Transfer Pairs
            </DialogTitle>
            <DialogDescription>
              Pairs of transactions where a positive amount matches a negative amount on the same day —
              usually money moving between your accounts. Pick a category and apply it to both sides.
            </DialogDescription>
          </DialogHeader>

          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : loadError ? (
            <div className="flex flex-col items-center justify-center py-12 text-center" data-testid="text-load-error">
              <AlertCircle className="w-8 h-8 text-destructive mb-3" />
              <p className="text-foreground font-medium">Couldn't load transactions.</p>
              <p className="text-sm text-muted-foreground mt-1">
                Please close this dialog and try again.
              </p>
            </div>
          ) : pairs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center" data-testid="text-no-transfers">
              <Badge variant="secondary" className="mb-3 bg-emerald-100 text-emerald-700 border-emerald-200">
                None found
              </Badge>
              <p className="text-foreground font-medium">No transfer pairs detected.</p>
              <p className="text-sm text-muted-foreground mt-1">
                Nothing matched a positive and negative amount on the same day.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 px-1 shrink-0">
                <div className="text-sm text-muted-foreground" data-testid="text-transfers-summary">
                  Found <span className="font-semibold text-foreground">{pairs.length}</span> pair
                  {pairs.length === 1 ? "" : "s"}
                  {unmatchedCount !== pairs.length && (
                    <>
                      {" "}
                      (<span className="font-semibold text-foreground">{unmatchedCount}</span> still need a category).
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Select value={targetCategoryId} onValueChange={setTargetCategoryId}>
                    <SelectTrigger className="w-56" data-testid="select-transfer-category">
                      <SelectValue placeholder="Pick a category" />
                    </SelectTrigger>
                    <SelectContent>
                      {(categories ?? []).map((c) => (
                        <SelectItem key={c.id} value={String(c.id)} data-testid={`option-category-${c.id}`}>
                          {c.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button variant="outline" size="sm" onClick={selectAll} data-testid="button-select-all-transfers">
                    Select all
                  </Button>
                  <Button variant="outline" size="sm" onClick={clearSelection} data-testid="button-clear-transfers">
                    Clear
                  </Button>
                </div>
              </div>

              <div className="flex-1 min-h-0 border rounded-md overflow-y-auto">
                <div className="divide-y">
                  {pairs.map((pair) => {
                    const isSelected = selectedKeys.has(pair.key);
                    const outflowCat = pair.outflow.categoryId
                      ? categoriesById.get(pair.outflow.categoryId)?.name
                      : null;
                    const inflowCat = pair.inflow.categoryId
                      ? categoriesById.get(pair.inflow.categoryId)?.name
                      : null;
                    const outflowSub = pair.outflow.subsidiaryId
                      ? subsidiariesById.get(pair.outflow.subsidiaryId)?.name
                      : null;
                    const inflowSub = pair.inflow.subsidiaryId
                      ? subsidiariesById.get(pair.inflow.subsidiaryId)?.name
                      : null;
                    const outflowAmount = Number(pair.outflow.amount);
                    const inflowAmount = Number(pair.inflow.amount);
                    return (
                      <div
                        key={pair.key}
                        className={`p-4 ${isSelected ? "bg-primary/5" : ""}`}
                        data-testid={`row-transfer-${pair.key}`}
                      >
                        <div className="flex items-center gap-3 mb-3">
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={(checked) => togglePair(pair.key, checked as boolean)}
                            data-testid={`checkbox-transfer-${pair.key}`}
                          />
                          <span className="font-mono text-sm text-muted-foreground">
                            {format(new Date(pair.date), "MMM d, yyyy")}
                          </span>
                          <span className="font-mono font-semibold">
                            ${Number(pair.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </span>
                          {pair.alreadyMatched && (
                            <Badge variant="secondary" className="bg-emerald-100 text-emerald-700 border-emerald-200">
                              Already categorized
                            </Badge>
                          )}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pl-7">
                          <div
                            className="flex items-start gap-2 p-3 rounded-md bg-rose-50 dark:bg-rose-950/30 border border-rose-100 dark:border-rose-900/50"
                            data-testid={`side-outflow-${pair.outflow.id}`}
                          >
                            <ArrowUp className="w-4 h-4 text-rose-600 mt-0.5 shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground mb-1">
                                <div className="flex items-center gap-2">
                                  <span>Outflow</span>
                                  <span className="font-mono">#{pair.outflow.id}</span>
                                </div>
                                <span className="font-mono font-semibold text-rose-700 dark:text-rose-300">
                                  ${outflowAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                </span>
                              </div>
                              <div className="text-sm text-foreground truncate">
                                {pair.outflow.description}
                              </div>
                              <div className="text-xs text-muted-foreground mt-1">
                                Category: {outflowCat ?? "—"} · Entity: {outflowSub ?? "—"}
                              </div>
                            </div>
                          </div>
                          <div
                            className="flex items-start gap-2 p-3 rounded-md bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/50"
                            data-testid={`side-inflow-${pair.inflow.id}`}
                          >
                            <ArrowDown className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground mb-1">
                                <div className="flex items-center gap-2">
                                  <span>Inflow</span>
                                  <span className="font-mono">#{pair.inflow.id}</span>
                                </div>
                                <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                                  ${inflowAmount.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                </span>
                              </div>
                              <div className="text-sm text-foreground truncate">
                                {pair.inflow.description}
                              </div>
                              <div className="text-xs text-muted-foreground mt-1">
                                Category: {inflowCat ?? "—"} · Entity: {inflowSub ?? "—"}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-close-transfers">
              Close
            </Button>
            {pairs.length > 0 && (
              <Button
                onClick={() => setConfirmOpen(true)}
                disabled={selectedKeys.size === 0 || !targetCategoryId || updateMutation.isPending}
                data-testid="button-apply-transfers"
              >
                {updateMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : null}
                Apply category to {selectedKeys.size} pair{selectedKeys.size === 1 ? "" : "s"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <ArrowLeftRight className="w-5 h-5 text-primary" />
              Categorize {selectedKeys.size} transfer pair{selectedKeys.size === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Both sides of every selected pair ({idsToUpdate.length} transactions) will be set to{" "}
              <span className="font-semibold text-foreground">{selectedCategoryName}</span>.
              You can change them back individually afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-apply-transfers">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => updateMutation.mutate()}
              disabled={updateMutation.isPending}
              data-testid="button-confirm-apply-transfers"
            >
              {updateMutation.isPending ? "Applying..." : "Yes, apply"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
