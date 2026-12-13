//// Pure UTC POSIX ms period indexing, Gregorian calendar arithmetic, and hour checks.

use aiken/collection/list
use v2/policy/types.{
  HourSpan, Window, day_ms, is_uint, kind_custom, kind_day, kind_month,
  kind_week, max_custom_ms, max_interval_ms, min_custom_ms,
  week_monday_offset_ms, week_ms,
}

/// True when [lower, upper) is a valid non-empty finite UTC POSIX ms interval.
pub fn is_valid_interval(lower: Int, upper: Int) -> Bool {
  is_uint(lower) && is_uint(upper) && lower < upper
}

/// True when [lower, upper) is valid and at most 120000 ms (120s).
pub fn is_bounded_pay_interval(lower: Int, upper: Int) -> Bool {
  is_valid_interval(lower, upper) && upper - lower <= max_interval_ms
}

/// UTC hour (0..23) for non-negative POSIX ms timestamp.
pub fn hour_of(t_ms: Int) -> Int {
  t_ms % day_ms / 3600000
}

fn hour_in_spans(spans: List<HourSpan>, hr: Int) -> Bool {
  list.any(spans, fn(s) { hr >= s.start && hr < s.end })
}

/// Empty hours is unrestricted. Otherwise both lower and upper - 1 must fall in configured spans.
pub fn hours_allowed(hours: List<HourSpan>, lower: Int, upper: Int) -> Bool {
  when hours is {
    [] -> True
    _ ->
      hour_in_spans(hours, hour_of(lower)) && hour_in_spans(
        hours,
        hour_of(upper - 1),
      )
  }
}

/// Howard Hinnant civil_from_days: pure integer Gregorian UTC (year, month 1..12) for t_ms >= 0.
pub fn utc_year_month(t_ms: Int) -> (Int, Int) {
  let days = t_ms / day_ms
  let z = days + 719468
  let era = z / 146097
  let doe = z - era * 146097
  let yoe = ( doe - doe / 1460 + doe / 36524 - doe / 146096 ) / 365
  let y = yoe + era * 400
  let doy = doe - ( 365 * yoe + yoe / 4 - yoe / 100 )
  let mp = ( 5 * doy + 2 ) / 153
  let m =
    if mp < 10 {
      mp + 3
    } else {
      mp - 9
    }
  let year =
    if m <= 2 {
      y + 1
    } else {
      y
    }
  (year, m)
}

pub fn day_index(t_ms: Int) -> Int {
  t_ms / day_ms
}

/// Monday-anchored UTC week index (1970-01-05 is Monday = 345600000 ms).
pub fn week_index(t_ms: Int) -> Int {
  ( t_ms + week_monday_offset_ms ) / week_ms
}

/// Gregorian month index: year * 12 + month - 1.
pub fn month_index(t_ms: Int) -> Int {
  let (year, month) = utc_year_month(t_ms)
  year * 12 + month - 1
}

/// Compute the period index for timestamp `t_ms` under `window`.
pub fn period_index(w: Window, t_ms: Int) -> Option<Int> {
  if !is_uint(t_ms) || !is_uint(w.anchor_ms) || !is_uint(w.length_ms) || t_ms < w.anchor_ms {
    None
  } else if w.kind == kind_day {
    if w.length_ms == 0 || w.length_ms == day_ms {
      Some(day_index(t_ms))
    } else {
      None
    }
  } else if w.kind == kind_week {
    if w.length_ms == 0 || w.length_ms == week_ms {
      Some(week_index(t_ms))
    } else {
      None
    }
  } else if w.kind == kind_month {
    Some(month_index(t_ms))
  } else if w.kind == kind_custom {
    if w.length_ms >= min_custom_ms && w.length_ms <= max_custom_ms {
      Some(( t_ms - w.anchor_ms ) / w.length_ms)
    } else {
      None
    }
  } else {
    None
  }
}

/// Returns Some(index) iff [lower, upper) does not cross a period boundary (INV-08).
pub fn window_period_index(w: Window, lower: Int, upper: Int) -> Option<Int> {
  if !is_valid_interval(lower, upper) {
    None
  } else {
    when (period_index(w, lower), period_index(w, upper - 1)) is {
      (Some(lo), Some(hi)) ->
        if lo == hi {
          Some(lo)
        } else {
          None
        }
      _ -> None
    }
  }
}
