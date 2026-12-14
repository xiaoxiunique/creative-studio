//! When a topic's videos go out: its slots on a given day, and where a video
//! that missed its slot goes next.

use super::Slots;
use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, Weekday};

/// Two posts of a topic are at least this far apart.
pub const MIN_GAP_MINUTES: i64 = 120;
/// One video goes out on its platforms this far apart, in account order.
pub const PLATFORM_STAGGER_MINUTES: i64 = 10;
/// How far ahead `next_free` looks.
const LOOK_AHEAD_DAYS: i64 = 14;

/// The day's slots in time order: `weekend` on Saturday and Sunday.
pub fn slot_times(slots: &Slots, date: NaiveDate) -> Vec<NaiveDateTime> {
    let list = match date.weekday() {
        Weekday::Sat | Weekday::Sun => &slots.weekend,
        _ => &slots.weekday,
    };
    let mut out: Vec<NaiveDateTime> = list
        .iter()
        .filter_map(|at| super::post_minutes(at))
        .filter_map(|m| date.and_hms_opt(m / 60, m % 60, 0))
        .collect();
    out.sort();
    out
}

/// The first slot at or after `earliest` that is at least `MIN_GAP_MINUTES`
/// from every time in `taken`; the last slot looked at when none is.
pub fn next_free(slots: &Slots, earliest: NaiveDateTime, taken: &[NaiveDateTime]) -> NaiveDateTime {
    let mut last = earliest;
    for day in 0..=LOOK_AHEAD_DAYS {
        for t in slot_times(slots, earliest.date() + Duration::days(day)) {
            if t < earliest {
                continue;
            }
            last = t;
            if taken
                .iter()
                .all(|x| (t - *x).num_minutes().abs() >= MIN_GAP_MINUTES)
            {
                return t;
            }
        }
    }
    last
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slots() -> Slots {
        Slots {
            weekday: ["12:00", "17:30", "20:00", "21:45"]
                .map(String::from)
                .to_vec(),
            weekend: ["10:30", "15:00", "20:00", "22:00"]
                .map(String::from)
                .to_vec(),
        }
    }

    fn at(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }

    fn hm(ts: &[NaiveDateTime]) -> Vec<String> {
        ts.iter().map(|t| t.format("%H:%M").to_string()).collect()
    }

    #[test]
    fn weekday_and_weekend_slots() {
        let wed = NaiveDate::from_ymd_opt(2026, 11, 11).unwrap();
        let sat = NaiveDate::from_ymd_opt(2026, 11, 14).unwrap();
        assert_eq!(
            hm(&slot_times(&slots(), wed)),
            ["12:00", "17:30", "20:00", "21:45"]
        );
        assert_eq!(
            hm(&slot_times(&slots(), sat)),
            ["10:30", "15:00", "20:00", "22:00"]
        );
    }

    #[test]
    fn next_free_takes_the_planned_slot_when_open() {
        assert_eq!(
            next_free(&slots(), at("2026-11-11 11:00"), &[]),
            at("2026-11-11 12:00")
        );
    }

    #[test]
    fn late_confirms_spread_out() {
        let mut taken = Vec::new();
        for want in ["2026-11-11 21:45", "2026-11-12 12:00", "2026-11-12 17:30"] {
            let t = next_free(&slots(), at("2026-11-11 21:00"), &taken);
            assert_eq!(t, at(want));
            taken.push(t);
        }
    }

    #[test]
    fn gap_counts_posts_already_made() {
        assert_eq!(
            next_free(&slots(), at("2026-11-11 20:30"), &[at("2026-11-11 20:00")]),
            at("2026-11-12 12:00")
        );
    }

    #[test]
    fn woken_after_missed_slots() {
        assert_eq!(
            next_free(&slots(), at("2026-11-11 23:10"), &[]),
            at("2026-11-12 12:00")
        );
    }
}
