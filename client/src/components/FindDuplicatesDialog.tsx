import { useMemo, useState, useEffect } from "react";
import { format } from "date-fns";
import { Loader2, AlertCircle, Copy } from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { useTransactions } from "@/hooks/use-transactions";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { api } from "@shared/routes";
import type { Transaction } from "@shared/schema";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface FindDuplicatesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface DuplicateGroup {
  key: string;
  date: string;
  description: string;
  amount: string;
  transactions: Transaction[];
}

function normalizeDescription(s: string | null | undefined): string {
  return (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeAmount(a: string | number | null | undefined): string {
  const n = Number(a ?? 0);
  return n.toFixed(2);
}

function normalizeDate(d: string | Date | null | undefined): string {
  if (!d) return "";
  try {
    return format(new Date(d), "yyyy-MM-dd");
  } catch {
    return String(d);
  }
}

export function FindDuplicatesDialog({ open, onOpenChange }: FindDuplicatesDialogProps) {
  const { data: transactions, isLoading, error: loadError } = useTransactions();
  const { toast } = useToast();
  const [idsToDelete, setIdsToDelete] = useState<Set<number>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  const duplicateGroups = useMemo<DuplicateGroup[]>(() => {
    if (!transactions || transactions.length === 0) return [];
    const groups = new Map<string, Transaction[]>();
    for (const t of transactions) {
      const key = `${normalizeDate(t.date)}|${normalizeAmount(t.amount)}|${normalizeDescription(t.description)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(t);
    }

    const dupGroups: DuplicateGroup[] = [];
    for (const [key, group] of groups.entries()) {
      if (group.length < 2) continue;
      const sorted = [...group].sort((a, b) => a.id - b.id);
      dupGroups.push({
        key,
        date: normalizeDate(sorted[0].date),
        description: sorted[0].description ?? "",
        amount: normalizeAmount(sorted[0].amount),
        transactions: sorted,
      });
    }

    dupGroups.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return dupGroups;
  }, [transactions]);

  // When the dialog opens (or duplicates change), pre-select everything except
  // the lowest-id transaction in each group as the "keeper".
  useEffect(() => {
    if (!open) return;
    const initial = new Set<number>();
    for (const g of duplicateGroups) {
      for (let i = 1; i < g.transactions.length; i++) {
        initial.add(g.transactions[i].id);
      }
    }
    setIdsToDelete(initial);
  }, [open, duplicateGroups]);

  const totalDuplicateRows = duplicateGroups.reduce((sum, g) => sum + g.transactions.length, 0);
  const totalExtraRows = duplicateGroups.reduce((sum, g) => sum + g.transactions.length - 1, 0);

  const toggleId = (id: number, checked: boolean) => {
    setIdsToDelete(prev => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectAllExtras = () => {
    const all = new Set<number>();
    for (const g of duplicateGroups) {
      for (let i = 1; i < g.transactions.length; i++) {
        all.add(g.transactions[i].id);
      }
    }
    setIdsToDelete(all);
  };

  const clearSelection = () => setIdsToDelete(new Set());

  const deleteMutation = useMutation({
    mutationFn: () =>
      apiRequest("DELETE", "/api/transactions/batch/delete", { ids: Array.from(idsToDelete) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
      toast({
        title: "Duplicates removed",
        description: `Deleted ${idsToDelete.size} duplicate transaction${idsToDelete.size === 1 ? "" : "s"}.`,
      });
      setIdsToDelete(new Set());
      setConfirmOpen(false);
      onOpenChange(false);
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete duplicates",
        variant: "destructive",
      });
    },
  });

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-4xl max-h-[85vh] flex flex-col" data-testid="dialog-find-duplicates">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Copy className="w-5 h-5" />
              Find Duplicate Transactions
            </DialogTitle>
            <DialogDescription>
              Transactions are grouped by exact match on date, amount, and description.
              The oldest entry in each group is kept by default; uncheck rows you want to keep instead.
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
          ) : duplicateGroups.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center" data-testid="text-no-duplicates">
              <Badge variant="secondary" className="mb-3 bg-emerald-100 text-emerald-700 border-emerald-200">
                All clean
              </Badge>
              <p className="text-foreground font-medium">No duplicate transactions found.</p>
              <p className="text-sm text-muted-foreground mt-1">
                Every transaction has a unique combination of date, amount, and description.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3 flex-1 min-h-0 overflow-hidden">
              <div className="flex items-center justify-between gap-4 px-1 shrink-0">
                <div className="text-sm text-muted-foreground" data-testid="text-duplicate-summary">
                  Found <span className="font-semibold text-foreground">{duplicateGroups.length}</span> duplicate group
                  {duplicateGroups.length === 1 ? "" : "s"} containing{" "}
                  <span className="font-semibold text-foreground">{totalDuplicateRows}</span> rows
                  ({totalExtraRows} extra to remove).
                </div>
                <div className="flex gap-2 shrink-0">
                  <Button variant="outline" size="sm" onClick={selectAllExtras} data-testid="button-select-all-extras">
                    Select all extras
                  </Button>
                  <Button variant="outline" size="sm" onClick={clearSelection} data-testid="button-clear-selection">
                    Clear
                  </Button>
                </div>
              </div>

              <div className="flex-1 min-h-0 border rounded-md overflow-y-auto">
                <div className="divide-y">
                  {duplicateGroups.map((group) => (
                    <div key={group.key} className="p-4" data-testid={`group-duplicate-${group.key}`}>
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2 text-sm">
                          <Badge variant="outline">{group.transactions.length} copies</Badge>
                          <span className="font-mono text-muted-foreground">
                            {format(new Date(group.date), "MMM d, yyyy")}
                          </span>
                          <span className="font-mono font-semibold">
                            ${Number(group.amount).toFixed(2)}
                          </span>
                          <span className="text-foreground truncate max-w-[400px]">
                            {group.description}
                          </span>
                        </div>
                      </div>
                      <div className="space-y-1.5 pl-2">
                        {group.transactions.map((t, idx) => {
                          const isMarked = idsToDelete.has(t.id);
                          return (
                            <div
                              key={t.id}
                              className={`flex items-center gap-3 p-2 rounded-md text-sm ${
                                isMarked ? "bg-destructive/5" : "bg-muted/30"
                              }`}
                              data-testid={`row-duplicate-${t.id}`}
                            >
                              <Checkbox
                                checked={isMarked}
                                onCheckedChange={(checked) => toggleId(t.id, checked as boolean)}
                                data-testid={`checkbox-duplicate-${t.id}`}
                              />
                              <span className="font-mono text-xs text-muted-foreground w-16">
                                #{t.id}
                              </span>
                              <span className="flex-1 truncate text-foreground">
                                {t.description}
                              </span>
                              {!isMarked && idx === 0 && (
                                <Badge variant="secondary" className="bg-emerald-100 text-emerald-700 border-emerald-200">
                                  Keeping
                                </Badge>
                              )}
                              {isMarked && (
                                <Badge variant="secondary" className="bg-destructive/10 text-destructive border-destructive/20">
                                  Will delete
                                </Badge>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-close-duplicates">
              Close
            </Button>
            {duplicateGroups.length > 0 && (
              <Button
                variant="destructive"
                onClick={() => setConfirmOpen(true)}
                disabled={idsToDelete.size === 0 || deleteMutation.isPending}
                data-testid="button-delete-duplicates"
              >
                {deleteMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                ) : null}
                Delete {idsToDelete.size} selected
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-destructive" />
              Delete {idsToDelete.size} duplicate transaction{idsToDelete.size === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes the selected rows. The transactions you left unchecked will be kept.
              This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete-duplicates">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteMutation.mutate()}
              disabled={deleteMutation.isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete-duplicates"
            >
              {deleteMutation.isPending ? "Deleting..." : "Yes, delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
