package com.fares.systemquests;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.media.AudioAttributes;
import android.net.Uri;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** Fires the real Android notification for one reminder, whatever the WebView is doing. */
public class ReminderReceiver extends BroadcastReceiver {

    /** v11 channel: a channel keeps the sound it was created with, so the longer chime needs a new id */
    static final String CHANNEL_ID = "quests_v2";
    /** the channel v10 posted to. removed so he never sees two channels in Android settings */
    static final String OLD_CHANNEL_ID = "quests";

    /** the one place the channel is made: the app and the alarm both go through it */
    static void ensureChannel(Context context, NotificationManager nm) {
        if (Build.VERSION.SDK_INT < 26 || nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "إشعارات المهام", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("إشعار عند حلول موعد مهمة");
        ch.enableVibration(true);
        ch.enableLights(true);
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        ch.setSound(Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + context.getPackageName() + "/raw/chime"), attrs);
        nm.createNotificationChannel(ch);
        try {
            // the old channel's sound can never be changed, and leaving it behind would show him two
            // "إشعارات المهام" channels. it goes for good.
            nm.deleteNotificationChannel(OLD_CHANNEL_ID);
        } catch (Exception e) { /* already gone */ }
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String id = intent.getStringExtra("id");
        String title = intent.getStringExtra("title");
        if (title == null || title.length() == 0) title = "مهمة مستحقة";

        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= 26) {
            ensureChannel(context, nm);
        }

        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("questId", id);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent content = PendingIntent.getActivity(context, id == null ? 0 : id.hashCode(), open, flags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(context, CHANNEL_ID);
        } else {
            b = new Notification.Builder(context);
            b.setPriority(Notification.PRIORITY_HIGH);
            b.setDefaults(Notification.DEFAULT_ALL);
        }
        // just the quest name, nothing else: no prefix, no rank, no times
        String line = title;
        b.setSmallIcon(R.drawable.ic_stat_ascend)
                .setColor(0xFF7A22E0)
                .setLargeIcon(android.graphics.BitmapFactory.decodeResource(context.getResources(), R.drawable.ic_large_ascend))
                .setContentTitle("Ascend")
                .setContentText(line)
                .setStyle(new Notification.BigTextStyle().bigText(line))
                .setAutoCancel(true)
                .setContentIntent(content)
                .setWhen(System.currentTimeMillis());

        nm.notify(id == null ? 1 : id.hashCode(), b.build());
    }
}
