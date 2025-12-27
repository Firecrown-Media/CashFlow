import { ArrowUpRight, ArrowDownRight, DollarSign, Activity } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

interface StatsCardProps {
  title: string;
  value: string | number;
  trend?: string;
  trendUp?: boolean;
  icon?: "dollar" | "activity";
}

export function StatsCard({ title, value, trend, trendUp, icon }: StatsCardProps) {
  return (
    <Card className="shadow-sm hover:shadow-md transition-shadow duration-300">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {title}
        </CardTitle>
        {icon === "dollar" ? (
          <DollarSign className="h-4 w-4 text-muted-foreground" />
        ) : (
          <Activity className="h-4 w-4 text-muted-foreground" />
        )}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold font-mono tracking-tight">{value}</div>
        {trend && (
          <div className="flex items-center gap-1 mt-1">
            {trendUp ? (
              <ArrowUpRight className="h-4 w-4 text-emerald-500" />
            ) : (
              <ArrowDownRight className="h-4 w-4 text-rose-500" />
            )}
            <p className={`text-xs ${trendUp ? 'text-emerald-500' : 'text-rose-500'}`}>
              {trend} from last month
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
