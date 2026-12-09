package com.fares.systemquests;

/**
 * Pure arithmetic for one question: given the clock and the moment this alarm last rang,
 * which moment should be on Android's queue right now?
 *
 * It lives apart from the Android classes so the rule can be run and checked on a plain JVM.
 * The rule, in order:
 *  - the alarm's own next moment, if it is still ahead and has not already rung;
 *  - otherwise, if that moment is inside the minute that is running right now and it has NOT rung yet,
 *    ring at once (now + 1.5 s) instead of dropping it;
 *  - otherwise nothing. A moment that already rang can never be armed a second time.
 */
final class AlarmPlan {

    private AlarmPlan() { }

    /** daysMask bit 0 = Sunday, the numbering the app uses. onceAt is 0 for a repeating alarm. */
    static long planAt(int hour, int minute, long onceAt, int daysMask, long now, long last) {
        long at = nextAt(hour, minute, onceAt, daysMask, now);
        if (at <= 0) {
            long due = nextAt(hour, minute, onceAt, daysMask, now - 60000L);
            if (due <= 0 || now - due >= 60000L) return 0L;
            if (due <= last) return 0L;   // that occurrence already rang: never arm it twice
            return now + 1500L;
        }
        if (at <= last) return 0L;        // already rung at that moment
        return at;
    }

    static long nextAt(int hour, int minute, long onceAt, int daysMask, long from) {
        if (onceAt > 0L) return onceAt > from ? onceAt : 0L;
        if (daysMask == 0) return 0L;
        java.util.Calendar c = java.util.Calendar.getInstance();
        for (int i = 0; i < 8; i++) {
            c.setTimeInMillis(from);
            c.add(java.util.Calendar.DAY_OF_YEAR, i);
            c.set(java.util.Calendar.HOUR_OF_DAY, hour);
            c.set(java.util.Calendar.MINUTE, minute);
            c.set(java.util.Calendar.SECOND, 0);
            c.set(java.util.Calendar.MILLISECOND, 0);
            long at = c.getTimeInMillis();
            if (at <= from) continue;
            int wd = c.get(java.util.Calendar.DAY_OF_WEEK) - 1;
            if ((daysMask & (1 << wd)) != 0) return at;
        }
        return 0L;
    }
}
