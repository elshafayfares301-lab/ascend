package com.fares.systemquests;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;

/**
 * The saved wake-up alarms. One entry per alarm: the wall clock it rings at, the weekdays it runs on
 * (or a single date for a one-off), whether it is on, how long it rings and how long a snooze is.
 * The web app owns the list; this only reads it and works out the next moment it should ring.
 */
class AlarmStore {

    static final String PREFS = "sysquest";
    private static final String KEY = "alarms_json";

    static String raw(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]");
    }

    /** the alarms that belong to schedule slots, kept apart so the alarm tab never lists them */
    static final String SLOT_KEY = "slot_alarms_json";

    static String rawSlots(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(SLOT_KEY, "[]");
    }

    static void saveSlots(Context c, String json) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(SLOT_KEY, json == null || json.length() < 2 ? "[]" : json).apply();
    }

    static void save(Context c, String json) {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY, json == null || json.length() < 2 ? "[]" : json).apply();
    }

    private static final String KEY_LAST = "last_fired_json";

    /** the moment this alarm last rang at, so the same occurrence can never be armed twice */
    static long lastFired(Context c, String id) {
        if (id == null || id.length() == 0) return 0L;
        try {
            JSONObject o = new JSONObject(c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_LAST, "{}"));
            return o.optLong(id, 0L);
        } catch (Exception e) {
            return 0L;
        }
    }

    static void setLastFired(Context c, String id, long at) {
        if (id == null || id.length() == 0 || at <= 0) return;
        try {
            SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            JSONObject o = new JSONObject(sp.getString(KEY_LAST, "{}"));
            o.put(id, at);
            sp.edit().putString(KEY_LAST, o.toString()).apply();
        } catch (Exception e) { /* a missed note is never worth a crash */ }
    }

    /** the next moment this alarm rings, or 0 when it is off or has no day left */
    static long nextAt(JSONObject a, long from) {
        try {
            if (a == null || !a.optBoolean("enabled", true)) return 0L;
            int hour = a.optInt("hour", 7);
            int minute = a.optInt("minute", 0);
            String once = a.optString("onceDate", "");
            if (once.length() >= 10) {
                Calendar c = Calendar.getInstance();
                int y = Integer.parseInt(once.substring(0, 4));
                int mo = Integer.parseInt(once.substring(5, 7)) - 1;
                int d = Integer.parseInt(once.substring(8, 10));
                c.set(y, mo, d, hour, minute, 0);
                c.set(Calendar.MILLISECOND, 0);
                long at = c.getTimeInMillis();
                return at > from ? at : 0L;
            }
            JSONArray days = a.optJSONArray("days");
            if (days == null || days.length() == 0) return 0L;
            for (int i = 0; i < 8; i++) {
                Calendar c = Calendar.getInstance();
                c.add(Calendar.DAY_OF_YEAR, i);
                c.set(Calendar.HOUR_OF_DAY, hour);
                c.set(Calendar.MINUTE, minute);
                c.set(Calendar.SECOND, 0);
                c.set(Calendar.MILLISECOND, 0);
                long at = c.getTimeInMillis();
                if (at <= from) continue;
                int wd = c.get(Calendar.DAY_OF_WEEK) - 1; // 0 = Sunday, the same numbering the app uses
                for (int k = 0; k < days.length(); k++) {
                    if (days.optInt(k, -1) == wd) return at;
                }
            }
            return 0L;
        } catch (Exception e) {
            return 0L;
        }
    }
}
