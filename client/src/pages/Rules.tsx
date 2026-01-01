import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { insertRuleSchema, type InsertRule } from "@shared/schema";
import { useRules, useCreateRule } from "@/hooks/use-rules";
import { useCategories } from "@/hooks/use-categories";
import { Sidebar } from "@/components/Sidebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useTransactions, useAutoCodeTransactions } from "@/hooks/use-transactions";
import { Loader2, GitBranch, ArrowRight, Wand2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

export default function Rules() {
  const { data: rules, isLoading: rulesLoading } = useRules();
  const { data: categories } = useCategories();
  const { data: transactions } = useTransactions();
  const { mutate, isPending } = useCreateRule();
  const { mutate: autoCode, isPending: isAutoCoding } = useAutoCodeTransactions();
  const { toast } = useToast();

  const uncategorizedCount = transactions?.filter(t => t.status === "uncategorized").length || 0;

  const handleApplyRules = () => {
    autoCode(undefined, {
      onSuccess: (data) => {
        // Force refetch of transactions to update the UI
        queryClient.refetchQueries({ queryKey: [api.transactions.list.path] });
        toast({
          title: "Rules Applied",
          description: `Successfully categorized ${data.processedCount} transactions.`,
        });
      },
      onError: () => {
        toast({
          title: "Error",
          description: "Failed to apply rules to transactions.",
          variant: "destructive",
        });
      }
    });
  };

  const form = useForm<InsertRule>({
    resolver: zodResolver(insertRuleSchema),
    defaultValues: { keyword: "", categoryId: undefined },
  });

  function onSubmit(data: InsertRule) {
    mutate(data, {
      onSuccess: () => form.reset(),
    });
  }

  // Helper to find category name by ID
  const getCategoryName = (id: number) => categories?.find(c => c.id === id)?.name || "Unknown";

  return (
    <div className="flex min-h-screen bg-background font-sans">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 max-w-5xl">
        <div className="mb-8 flex justify-between items-end">
          <div>
            <h2 className="text-3xl font-bold tracking-tight">Rules Engine</h2>
            <p className="text-muted-foreground mt-1">Teach the system how to automatically categorize your transactions.</p>
          </div>
          <Button 
            onClick={handleApplyRules} 
            disabled={isAutoCoding || uncategorizedCount === 0}
            className="gap-2"
          >
            {isAutoCoding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            Apply Rules ({uncategorizedCount})
          </Button>
        </div>

        <div className="grid gap-8 md:grid-cols-2">
          {/* Create Rule Form */}
          <Card>
            <CardHeader>
              <CardTitle>New Rule</CardTitle>
              <CardDescription>If a description contains "X", set category to "Y".</CardDescription>
            </CardHeader>
            <CardContent>
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                  <FormField
                    control={form.control}
                    name="keyword"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Keyword (in description)</FormLabel>
                        <FormControl>
                          <Input placeholder="e.g. Netflix" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="categoryId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Assign to Category</FormLabel>
                        <Select
                          onValueChange={(val) => field.onChange(parseInt(val))}
                          value={field.value ? String(field.value) : undefined}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue placeholder="Select a category" />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {categories?.map((cat) => (
                              <SelectItem key={cat.id} value={String(cat.id)}>
                                {cat.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Button type="submit" disabled={isPending} className="w-full">
                    {isPending ? "Creating..." : "Create Rule"}
                  </Button>
                </form>
              </Form>
            </CardContent>
          </Card>

          {/* List */}
          <Card>
            <CardHeader>
              <CardTitle>Active Rules</CardTitle>
              <CardDescription>
                {rulesLoading ? "Loading..." : `${rules?.length || 0} rules active`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {rulesLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="animate-spin text-muted-foreground" />
                </div>
              ) : (
                <div className="space-y-2">
                  {rules?.map((rule) => (
                    <div 
                      key={rule.id} 
                      className="flex items-center justify-between p-3 rounded-lg border border-border bg-card hover:shadow-sm transition-all"
                    >
                      <div className="flex items-center gap-3">
                        <GitBranch className="w-4 h-4 text-muted-foreground" />
                        <code className="bg-secondary px-2 py-0.5 rounded text-sm font-medium">
                          "{rule.keyword}"
                        </code>
                      </div>
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <ArrowRight className="w-4 h-4" />
                        <span className="text-sm font-medium text-foreground">
                          {getCategoryName(rule.categoryId)}
                        </span>
                      </div>
                    </div>
                  ))}
                  {rules?.length === 0 && (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      No rules defined.
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}
