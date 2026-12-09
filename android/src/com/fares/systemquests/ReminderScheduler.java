package com.fares.systemquests;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/** Keeps the OS alarm queue in step with the reminders the web app hands over. */
class ReminderScheduler {

    static final String PREFS = "sysquest";
    private static final String KEY_REMINDERS = "reminders_json";
    private static final String KEY_SCHEDULED = "scheduled_ids";

    static void applyAll(Context c, String json) {
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        sp.edit().putString(KEY_REMINDERS, json == null ? "[]" : json).apply();
        rescheduleAll(c);
    }

    static void rescheduleAll(Context c) {
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String json = sp.getString(KEY_REMINDERS, "[]");
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Set<String> previous = new HashSet<String>(sp.getStringSet(KEY_SCHEDULED, new HashSet<String>()));
        Set<String> current = new HashSet<String>();
        long now = System.currentTimeMillis();

        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String id = o.optString("id", "");
                String title = o.optString("title", "");
                long at = o.optLong("at", 0L);
                if (id.length() == 0 || at <= now) continue;
                current.add(id);
                schedule(c, am, id, title, at);
            }
        } catch (Exception ignored) { }

        for (String stale : previous) {
            if (!current.contains(stale)) cancel(c, am, stale);
        }
        sp.edit().putStringSet(KEY_SCHEDULED, current).apply();
    }

    /**
     * A reminder a couple of minutes out, so the user can prove delivery in one step without
     * waiting for a real quest. Its id is never stored with the quest ids, so a normal resync
     * of the quest list leaves it alone.
     */
    static void testIn(Context c, int seconds) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long at = System.currentTimeMillis() + Math.max(10, seconds) * 1000L;
        schedule(c, am, "test-reminder", "الإشعار يعمل. إذا وصلتك هذه الرسالة فالموعد يصلك حتى والتطبيق مغلق.", at);
    }

    /**
     * The stop control: take the test alarm off the queue if it has not fired yet, and clear the
     * notification if it is on screen, which is what stops the sound.
     */
    static void cancelTest(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) cancel(c, am, "test-reminder");
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            try { nm.cancel("test-reminder".hashCode()); } catch (Exception e) { /* nothing posted */ }
        }
    }

    /** "armed|nextAt" - what the OS is actually holding right now, so the app can show it */
    static String info(Context c) {
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        Set<String> ids = sp.getStringSet(KEY_SCHEDULED, new HashSet<String>());
        String json = sp.getString(KEY_REMINDERS, "[]");
        int armed = 0;
        long next = 0L;
        long now = System.currentTimeMillis();
        try {
            JSONArray arr = new JSONArray(json);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String id = o.optString("id", "");
                long at = o.optLong("at", 0L);
                if (at > now && ids.contains(id)) {
                    armed++;
                    if (next == 0L || at < next) next = at;
                }
            }
        } catch (Exception ignored) { }
        return armed + "|" + next;
    }

    private static void schedule(Context c, AlarmManager am, String id, String title, long at) {
        PendingIntent pi = pending(c, id, title, at);
        try {
            if (Build.VERSION.SDK_INT >= 23) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (SecurityException e) {
            // exact alarms not permitted on this device: fall back to an inexact one so the reminder still fires
            am.set(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    private static void cancel(Context c, AlarmManager am, String id) {
        PendingIntent pi = pending(c, id, "", 0L);
        if (pi != null) {
            am.cancel(pi);
            pi.cancel();
        }
    }

    private static PendingIntent pending(Context c, String id, String title, long at) {
        Intent intent = new Intent(c, ReminderReceiver.class);
        intent.putExtra("id", id);
        intent.putExtra("title", title);
        intent.putExtra("at", at);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(c, id.hashCode(), intent, flags);
    }
}
