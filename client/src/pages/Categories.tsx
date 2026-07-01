import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { insertCategorySchema, type InsertCategory } from "@shared/schema";
import { useCategories, useCreateCategory, useUpdateCategory, useDeleteCategory } from "@/hooks/use-categories";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Sidebar } from "@/components/Sidebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Loader2, Tags, Pencil, Check, X, Trash2, Merge } from "lucide-react";

export default function Categories() {
  const { toast } = useToast();
  const { data: categories, isLoading } = useCategories();
  const { mutate, isPending } = useCreateCategory();
  const { mutate: updateCategory, isPending: isUpdating } = useUpdateCategory();
  const { mutate: deleteCategory, isPending: isDeleting } = useDeleteCategory();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [mergeFrom, setMergeFrom] = useState<Set<string>>(new Set());
  const [mergeInto, setMergeInto] = useState("");

  const mergeMutation = useMutation({
    mutationFn: async ({ from, into }: { from: string[]; into: string }) => {
      const res = await apiRequest("POST", "/api/categories/merge", { from, into });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/categories"] });
      queryClient.invalidateQueries({ queryKey: ["/api/categories/orphan-labels"] });
      queryClient.invalidateQueries({ queryKey: ["/api/ap-aging"] });
      queryClient.invalidateQueries({ queryKey: ["/api/monthly-forecasts"] });
      queryClient.invalidateQueries({ queryKey: ["/api/manual-outflows"] });
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/rules"] });
      queryClient.invalidateQueries({ queryKey: ["/api/vendor-categories"] });
      setMergeFrom(new Set());
      setMergeInto("");
      toast({ title: "Categories merged" });
    },
    onError: (error: any) => {
      toast({ title: "Failed to merge categories", description: error.message, variant: "destructive" });
    },
  });

  const { data: orphanLabels } = useQuery<string[]>({
    queryKey: ["/api/categories/orphan-labels"],
  });

  const categoryNames = (categories ?? []).map((c) => c.name);
  const orphanNames = orphanLabels ?? [];
  const runMerge = () => {
    const from = Array.from(mergeFrom).filter((n) => n !== mergeInto);
    if (from.length === 0 || !mergeInto) return;
    mergeMutation.mutate({ from, into: mergeInto });
  };

  const form = useForm<InsertCategory>({
    resolver: zodResolver(insertCategorySchema),
    defaultValues: { name: "" },
  });

  function onSubmit(data: InsertCategory) {
    mutate(data, {
      onSuccess: () => form.reset(),
    });
  }

  function startEdit(id: number, name: string) {
    setEditingId(id);
    setEditName(name);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditName("");
  }

  function saveEdit() {
    if (editingId && editName.trim()) {
      updateCategory({ id: editingId, name: editName.trim() }, {
        onSuccess: () => {
          setEditingId(null);
          setEditName("");
        }
      });
    }
  }

  return (
    <div className="flex min-h-screen bg-background font-sans">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 max-w-5xl">
        <div className="mb-8">
          <h2 className="text-3xl font-bold tracking-tight">Categories</h2>
          <p className="text-muted-foreground mt-1">Organize your transactions with custom categories.</p>
        </div>

        <div className="grid gap-8 md:grid-cols-2">
          {/* Create Form */}
          <Card>
            <CardHeader>
              <CardTitle>Create Category</CardTitle>
              <CardDescription>Add a new bucket for your spending.</CardDescription>
            </CardHeader>
            <CardContent>
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Category Name</FormLabel>
                        <FormControl>
                          <Input placeholder="e.g. Dining Out" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Button type="submit" disabled={isPending} className="w-full">
                    {isPending ? "Creating..." : "Create Category"}
                  </Button>
                </form>
              </Form>
            </CardContent>
          </Card>

          {/* List */}
          <Card>
            <CardHeader>
              <CardTitle>Your Categories</CardTitle>
              <CardDescription>
                {isLoading ? "Loading..." : `${categories?.length || 0} categories configured`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="animate-spin text-muted-foreground" />
                </div>
              ) : (
                <div className="space-y-2">
                  {categories?.map((cat) => (
                    <div 
                      key={cat.id} 
                      className="flex items-center gap-3 p-3 rounded-lg border border-border bg-secondary/20 hover:bg-secondary/50 transition-colors"
                    >
                      <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-primary">
                        <Tags className="w-4 h-4" />
                      </div>
                      {editingId === cat.id ? (
                        <div className="flex items-center gap-2 flex-1">
                          <Input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="flex-1"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === "Enter") saveEdit();
                              if (e.key === "Escape") cancelEdit();
                            }}
                            data-testid={`input-edit-category-${cat.id}`}
                          />
                          <Button 
                            size="icon" 
                            variant="ghost" 
                            onClick={saveEdit}
                            disabled={isUpdating}
                            data-testid={`button-save-category-${cat.id}`}
                          >
                            <Check className="w-4 h-4" />
                          </Button>
                          <Button 
                            size="icon" 
                            variant="ghost" 
                            onClick={cancelEdit}
                            data-testid={`button-cancel-category-${cat.id}`}
                          >
                            <X className="w-4 h-4" />
                          </Button>
                        </div>
                      ) : (
                        <>
                          <span className="font-medium flex-1">{cat.name}</span>
                          <Button 
                            size="icon" 
                            variant="ghost" 
                            onClick={() => startEdit(cat.id, cat.name)}
                            data-testid={`button-edit-category-${cat.id}`}
                          >
                            <Pencil className="w-4 h-4" />
                          </Button>
                          <Button 
                            size="icon" 
                            variant="ghost" 
                            onClick={() => deleteCategory(cat.id)}
                            disabled={isDeleting}
                            data-testid={`button-delete-category-${cat.id}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </>
                      )}
                    </div>
                  ))}
                  {categories?.length === 0 && (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      No categories yet. Create one to get started.
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Merge Categories Tool */}
        <Card className="mt-8">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Merge className="w-5 h-5" /> Merge Categories</CardTitle>
            <CardDescription>
              Combine duplicate or similar categories into one. Pick the categories to merge, then the category to keep. This moves transactions, rules, AP bills, vendor memory, manual items, and forecasts onto the kept category and deletes the merged ones.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {(categories?.length ?? 0) < 2 ? (
              <div className="text-sm text-muted-foreground">You need at least two categories to merge.</div>
            ) : (
              <div className="space-y-4">
                <div>
                  <p className="text-sm font-medium mb-2">Merge these categories</p>
                  <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                    {categoryNames.map((name) => (
                      <label key={name} className="flex items-center gap-2 rounded-md border p-2 cursor-pointer hover:bg-secondary/40" data-testid={`merge-from-${name}`}>
                        <Checkbox
                          checked={mergeFrom.has(name)}
                          disabled={name === mergeInto}
                          onCheckedChange={(checked) => {
                            setMergeFrom((prev) => {
                              const next = new Set(prev);
                              if (checked) next.add(name); else next.delete(name);
                              return next;
                            });
                          }}
                          data-testid={`checkbox-merge-${name}`}
                        />
                        <span className={`text-sm ${name === mergeInto ? "text-muted-foreground line-through" : ""}`}>{name}</span>
                      </label>
                    ))}
                  </div>
                  {orphanNames.length > 0 && (
                    <div className="mt-4">
                      <p className="text-sm font-medium mb-1">Unsaved labels in use</p>
                      <p className="text-xs text-muted-foreground mb-2">
                        These appear on bills or reports (like the Forecast Breakdown) but aren't saved categories. Select one and merge it into a category above to clean it up.
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                        {orphanNames.map((name) => (
                          <label key={`orphan-${name}`} className="flex items-center gap-2 rounded-md border border-dashed p-2 cursor-pointer hover:bg-secondary/40" data-testid={`merge-from-${name}`}>
                            <Checkbox
                              checked={mergeFrom.has(name)}
                              disabled={name === mergeInto}
                              onCheckedChange={(checked) => {
                                setMergeFrom((prev) => {
                                  const next = new Set(prev);
                                  if (checked) next.add(name); else next.delete(name);
                                  return next;
                                });
                              }}
                              data-testid={`checkbox-merge-${name}`}
                            />
                            <span className="text-sm">{name}</span>
                            <span className="text-[10px] text-muted-foreground border rounded px-1 ml-auto">unsaved</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <p className="text-sm font-medium mb-1">Keep this category</p>
                    <Select value={mergeInto} onValueChange={setMergeInto}>
                      <SelectTrigger className="w-56" data-testid="select-merge-into">
                        <SelectValue placeholder="Select category to keep" />
                      </SelectTrigger>
                      <SelectContent>
                        {categoryNames.map((name) => (
                          <SelectItem key={name} value={name}>{name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button
                    onClick={runMerge}
                    disabled={mergeMutation.isPending || !mergeInto || Array.from(mergeFrom).filter((n) => n !== mergeInto).length === 0}
                    data-testid="button-run-merge"
                  >
                    <Merge className="w-4 h-4 mr-2" />
                    {mergeMutation.isPending ? "Merging..." : "Merge"}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
