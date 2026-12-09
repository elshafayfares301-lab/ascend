package com.fares.systemquests;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * Puts the wake-up alarms on Android's alarm-clock queue. setAlarmClock is the primitive meant for
 * this: it is exact, it is exempt from Doze, it shows the alarm in the status bar, and the system
 * knows to keep it. Each alarm only ever has one future ring armed at a time.
 */
class AlarmScheduler {

    private static final String KEY_IDS = "alarm_ids";
    private static final String KEY_IDS_SLOT = "slot_alarm_ids";

    static void applyAll(Context c, String json) {
        AlarmStore.save(c, json);
        rescheduleAll(c);
    }

    static void applySlots(Context c, String json) {
        AlarmStore.saveSlots(c, json);
        rescheduleSlots(c);
    }

    static void rescheduleAll(Context c) {
        reschedule(c, AlarmStore.raw(c), KEY_IDS);
    }

    static void rescheduleSlots(Context c) {
        reschedule(c, AlarmStore.rawSlots(c), KEY_IDS_SLOT);
    }

    private static void reschedule(Context c, String json, String idKey) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        SharedPreferences sp = c.getSharedPreferences(AlarmStore.PREFS, Context.MODE_PRIVATE);
        Set<String> previous = new HashSet<String>(sp.getStringSet(idKey, new HashSet<String>()));
        Set<String> current = new HashSet<String>();
        long now = System.currentTimeMillis();
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject a = arr.getJSONObject(i);
                String id = a.optString("id", "");
                if (id.length() == 0) continue;
                cancel(c, am, id);
                if (!a.optBoolean("enabled", true)) continue;
                long at = AlarmPlan.planAt(a.optInt("hour", 7), a.optInt("minute", 0),
                        onceAt(a), daysMask(a), now, AlarmStore.lastFired(c, id));
                if (at <= 0) continue;
                current.add(id);
                arm(c, am, id, a.optString("label", ""), at,
                        a.optInt("ringMin", 5), a.optInt("snoozeMin", 5), a.optString("tone", "t1"));
            }
        } catch (Exception e) { /* a broken list must not stop the others */ }
        for (String stale : previous) {
            if (!current.contains(stale)) cancel(c, am, stale);
        }
        sp.edit().putStringSet(idKey, current).apply();
    }


    /** the single date of a one-off alarm as an instant, or 0 for a repeating one */
    private static long onceAt(JSONObject a) {
        try {
            String once = a.optString("onceDate", "");
            if (once.length() < 10) return 0L;
            java.util.Calendar c = java.util.Calendar.getInstance();
            c.clear();
            c.set(Integer.parseInt(once.substring(0, 4)), Integer.parseInt(once.substring(5, 7)) - 1,
                    Integer.parseInt(once.substring(8, 10)), a.optInt("hour", 7), a.optInt("minute", 0), 0);
            return c.getTimeInMillis();
        } catch (Exception e) {
            return 0L;
        }
    }

    /** the weekdays it runs on, as bits, 0 = Sunday */
    private static int daysMask(JSONObject a) {
        int mask = 0;
        try {
            JSONArray days = a.optJSONArray("days");
            if (days == null) return 0;
            for (int k = 0; k < days.length(); k++) {
                int wd = days.optInt(k, -1);
                if (wd >= 0 && wd <= 6) mask |= (1 << wd);
            }
        } catch (Exception e) { /* no days means it never repeats */ }
        return mask;
    }

    static void arm(Context c, AlarmManager am, String id, String label, long at, int ringMin, int snoozeMin, String tone) {
        PendingIntent pi = firePI(c, id, label, ringMin, snoozeMin, tone, at);
        Intent show = new Intent(c, MainActivity.class);
        show.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent showPI = PendingIntent.getActivity(c, id.hashCode() + 71, show, flags());
        try {
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, showPI), pi);
        } catch (SecurityException e) {
            // exact alarms not allowed on this phone: still fire, just not to the second
            try {
                if (Build.VERSION.SDK_INT >= 23) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                else am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
            } catch (Exception e2) {
                am.set(AlarmManager.RTC_WAKEUP, at, pi);
            }
        }
    }

    /** a snooze is one extra ring, not part of the alarm's own schedule */
    static void snooze(Context c, String id, String label, int minutes, int ringMin, String tone) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long at = System.currentTimeMillis() + Math.max(1, minutes) * 60000L;
        PendingIntent pi = firePI(c, "snooze:" + id, label, ringMin, minutes, tone, at);
        try {
            if (Build.VERSION.SDK_INT >= 23) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            else am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
        } catch (Exception e) {
            am.set(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    /** "armed|nextAt" so the app can show the next ring and how long until it */
    static String info(Context c) {
        int armed = 0;
        long next = 0L;
        long now = System.currentTimeMillis();
        try {
            JSONArray arr = new JSONArray(AlarmStore.raw(c));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject a = arr.getJSONObject(i);
                long at = AlarmStore.nextAt(a, now);
                if (at > 0) {
                    armed++;
                    if (next == 0L || at < next) next = at;
                }
            }
        } catch (Exception e) { /* nothing armed */ }
        return armed + "|" + next;
    }

    /** stop and snooze both call this: the occurrence is spent, so nothing stays on the queue */
    static void cancelFor(Context c, String id) {
        if (id == null || id.length() == 0) return;
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        cancel(c, am, id);
        cancel(c, am, "snooze:" + id);
    }

    private static void cancel(Context c, AlarmManager am, String id) {
        PendingIntent pi = PendingIntent.getBroadcast(c, id.hashCode(), fireIntent(c, id, "", 0, 0, "", 0L), flags() | PendingIntent.FLAG_NO_CREATE);
        if (pi != null) {
            am.cancel(pi);
            pi.cancel();
        }
    }

    /** the armed moment rides along, so the receiver can mark exactly that occurrence as spent */
    private static Intent fireIntent(Context c, String id, String label, int ringMin, int snoozeMin, String tone, long at) {
        Intent intent = new Intent(c, AlarmReceiver.class);
        intent.setAction(AlarmReceiver.ACTION_FIRE);
        intent.putExtra("id", id);
        intent.putExtra("label", label);
        intent.putExtra("ring", ringMin);
        intent.putExtra("snooze", snoozeMin);
        intent.putExtra("tone", tone == null || tone.length() == 0 ? "t1" : tone);
        intent.putExtra("at", at);
        return intent;
    }

    private static PendingIntent firePI(Context c, String id, String label, int ringMin, int snoozeMin, String tone, long at) {
        return PendingIntent.getBroadcast(c, id.hashCode(), fireIntent(c, id, label, ringMin, snoozeMin, tone, at), flags());
    }

    private static int flags() {
        int f = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) f |= PendingIntent.FLAG_IMMUTABLE;
        return f;
    }
}
