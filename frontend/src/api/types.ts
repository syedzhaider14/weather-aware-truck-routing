/** Types mirroring the Django API payloads (see backend/planner/services/planner.py). */

export type RiskLevelValue = 0 | 1 | 2 | 3 | 4;
export type RiskKey = 'low' | 'moderate' | 'high' | 'severe' | 'no_travel';
export type Factor = 'wind' | 'rain' | 'snow';
export type RouteStatus = 'clear' | 'caution' | 'danger' | 'no_travel';
export type WindBasis = 'sustained' | 'gust';
export type Interval = 10 | 25 | 50;

export interface Place {
  label: string;
  lat: number;
  lon: number;
  detail: string;
  kind: string;
  country_code: string;
}

export interface PlaceValue {
  label: string;
  lat?: number;
  lon?: number;
  detail?: string;
}

export interface BandScale {
  unit: string;
  bounds: [number, number, number, number];
  severe_upper_inclusive: boolean;
}

export interface LoadRule {
  id: string;
  wind_min_mph: number;
  wind_max_mph: number | null;
  load_over_lbs: number | null;
  level: RiskLevelValue;
  description: string;
}

export interface AppConfig {
  risk: {
    levels: { value: RiskLevelValue; key: RiskKey; label: string }[];
    scales: Record<Factor, BandScale>;
    load_rules: LoadRule[];
  };
  checkpoint_intervals_miles: Interval[];
  max_departure_days_ahead: number;
  heatmap_hours: number;
  truck: { max_speed_mph: number; tare_weight_lbs: number };
  routing_provider: string;
}

export interface PlanRequest {
  origin: PlaceValue;
  destination: PlaceValue;
  departure_time: string;
  load_weight_lbs: number;
  checkpoint_interval_miles: Interval;
  hos_enabled: boolean;
  wind_basis: WindBasis;
}

/** `null` = the forecast had no value (never zero by default). */
export interface CheckpointWeather {
  wind_mph: number | null;
  gust_mph: number | null;
  rain_in_hr: number | null;
  snow_in_hr: number | null;
  temp_f: number | null;
  weather_code: number | null;
}

export interface FactorRisk {
  value: number;
  level: RiskLevelValue;
  base_level: RiskLevelValue;
}

export interface CheckpointRisk {
  level: RiskLevelValue;
  drivers: Factor[];
  load_rule: string | null;
  /** Only the factors the forecast had values for. */
  factors: Partial<Record<Factor, FactorRisk>>;
}

export interface Checkpoint {
  index: number;
  mile: number;
  lat: number;
  lon: number;
  eta: string;
  elapsed_s: number;
  timezone: string;
  coverage_mi: number;
  weather: CheckpointWeather | null;
  risk: CheckpointRisk | null;
}

export interface RiskSegment {
  level: RiskLevelValue | -1;
  from_mi: number;
  to_mi: number;
  coordinates: [number, number][];
}

export interface Stop {
  kind: 'break' | 'rest';
  mile: number;
  lat: number;
  lon: number;
  start_time: string;
  duration_s: number;
}

export interface RouteResult {
  id: string;
  name: string;
  label: string;
  kind: 'primary' | 'alternate' | 'detour';
  rank: number;
  recommended: boolean;
  status: RouteStatus;
  comparison: string | null;
  distance_mi: number;
  drive_time_s: number;
  trip_time_s: number;
  departure_time: string;
  arrival_time: string;
  risk: {
    miles_by_level: Record<RiskKey, number>;
    unknown_mi: number;
    avg_risk: number;
    max_level: RiskLevelValue;
  };
  weather: {
    max_wind_mph: number | null;
    max_gust_mph: number | null;
    max_rain_in_hr: number | null;
    max_snow_in_hr: number | null;
    min_temp_f: number | null;
    max_temp_f: number | null;
  };
  /** [lon, lat] */
  geometry: [number, number][];
  track: { mile: number[]; elapsed_s: number[] };
  risk_segments: RiskSegment[];
  checkpoints: Checkpoint[];
  stops: Stop[];
}

export interface DepartureSlot {
  offset_h: number;
  departure_time: string;
  route_id: string;
  status: RouteStatus;
  max_level: RiskLevelValue;
  no_travel_mi: number;
  severe_mi: number;
  high_mi: number;
  moderate_mi: number;
  avg_risk: number;
  unknown_mi: number;
  trip_time_s: number;
}

export interface PlanResponse {
  id: string;
  generated_at: string;
  request: {
    origin: Place;
    destination: Place;
    departure_time: string;
    load_weight_lbs: number;
    checkpoint_interval_miles: Interval;
    hos_enabled: boolean;
    wind_basis: WindBasis;
  };
  provider: { name: string; truck_aware: boolean };
  assumptions: { truck_max_speed_mph: number; tare_weight_lbs: number; gross_weight_lbs: number; hos: boolean };
  bounds: [number, number, number, number];
  routes: RouteResult[];
  recommendation: {
    route_id: string;
    status: RouteStatus;
    headline: string;
    reasons: string[];
    ranking: string[];
  };
  departure_advisor: { best_offset_h: number; improves_on_now: boolean; slots: DepartureSlot[] };
  warnings: string[];
  timings_ms: Record<string, number>;
}

export type HeatmapField = 'wind' | 'gust' | 'rain' | 'snow' | 'temp' | 'risk';

export interface HeatmapResponse {
  start_time: string;
  step_s: number;
  hours: number;
  grid: {
    cols: number;
    rows: number;
    west: number;
    east: number;
    north: number;
    south: number;
    cell_mi: number;
    buffer_mi: number;
  };
  active: number[];
  scale: Record<Exclude<HeatmapField, 'risk'>, number>;
  fields: Record<HeatmapField, (number | null)[]>;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
