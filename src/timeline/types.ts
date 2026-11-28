/**
 * What `get_timeline_summary` returns, field for field as the Rust DTOs in `src-tauri/src/commands.rs` serialize
 * them (snake_case). Instants are millisecond RFC 3339 ending in `+00:00`; dates are local `YYYY-MM-DD`.
 *
 * TODO(v0.5.0 data task): `src/api.ts` gets the same types; once it does, re-export them from there instead.
 */
export interface TimelineSummary {
  date: string;
  day_start: string;
  day_end: string;
  generated_at: string;
  /** `before_collection`, `collection_started` or `collected`. */
  day_status: string;
  collection_started_at: string | null;
  first_recorded_date: string | null;
  segments: TimelineSegmentDto[];
  focus_segments: FocusSegmentDto[];
  active_segments: ActiveSegmentDto[];
  running: RunningSoftwareDto[];
  software: TimelineSoftwareDto[];
}

export interface TimelineSegmentDto {
  start: string;
  end: string;
  seconds: number;
  focus_identity_key: string | null;
  focus_hidden: boolean;
  is_active: boolean;
  start_reason: string;
}

export interface FocusSegmentDto {
  start: string;
  end: string;
  seconds: number;
  focus_identity_key: string | null;
  focus_hidden: boolean;
}

export interface ActiveSegmentDto {
  start: string;
  end: string;
  seconds: number;
  is_active: boolean;
}

export interface RunningSoftwareDto {
  identity_key: string;
  intervals: RunningIntervalDto[];
  window_intervals: WindowIntervalDto[];
  window_seconds: number;
}

export interface RunningIntervalDto {
  start: string;
  end: string;
  open: boolean;
}

export interface WindowIntervalDto {
  start: string;
  end: string;
}

export interface TimelineSoftwareDto {
  identity_key: string;
  display_name: string;
  icon_url: string | null;
  is_hidden: boolean;
}
