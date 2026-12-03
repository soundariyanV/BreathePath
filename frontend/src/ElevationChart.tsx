import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { num, type Route } from "./data";

type Props = { route: Route; metric?: "elevation" | "aqi" };

export default function ElevationChart({ route, metric = "elevation" }: Props) {
  const isAir = metric === "aqi";
  const unit = isAir ? " AQI" : " m";
  const label = isAir ? "US AQI" : "Elevation";
  const color = isAir ? "#78D6BC" : "#C8FA45";

  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart
        data={route.samples}
        margin={{ left: 0, right: 8, top: 5, bottom: 0 }}
        accessibilityLayer
        title={label + " along the route"}
      >
        <CartesianGrid vertical={false} stroke="#393F36" strokeDasharray="3 4" />
        <XAxis
          type="number"
          dataKey="km"
          domain={[0, "dataMax"]}
          tickFormatter={(value) => num(value, 1)}
          unit=" km"
          tick={{ fill: "#B8BFB5", fontSize: 10 }}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          width={41}
          domain={isAir ? [0, "auto"] : ["auto", "auto"]}
          tick={{ fill: "#B8BFB5", fontSize: 10 }}
          unit={unit}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip
          contentStyle={{ background: "#191D18", border: "1px solid #485044", borderRadius: 9 }}
          labelStyle={{ color: "#F4F5F0" }}
          formatter={(value) => [num(Number(value)) + unit, label]}
          labelFormatter={(value) => num(Number(value), 1) + " km"}
        />
        <Area
          type="linear"
          dataKey={metric}
          stroke={color}
          fill={color}
          fillOpacity={0.16}
          strokeWidth={2}
          connectNulls={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
