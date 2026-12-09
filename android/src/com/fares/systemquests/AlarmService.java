package com.fares.systemquests;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Owns the ringing. A wake lock and a looping player on the alarm stream, a full-screen notification
 * over the lock screen, and a timer that ends the ring by itself. When the timer runs out with nobody
 * there, the tone stops and a quiet note is left behind saying the alarm went off and was not stopped.
 */
public class AlarmService extends Service {

    static final String ACTION_RING = "com.fares.systemquests.ALARM_RING";
    static final String ACTION_STOP = "com.fares.systemquests.ALARM_STOP";
    static final String ACTION_SNOOZE = "com.fares.systemquests.ALARM_SNOOZE";

    static final String CHANNEL_RING = "alarm_ring";
    static final String CHANNEL_MISSED = "alarm_missed";
    private static final int NOTIF_RING = 8801;
    private static final int NOTIF_MISSED = 8802;

    private MediaPlayer player;
    private PowerManager.WakeLock lock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private String alarmId = "";
    private String alarmLabel = "";
    private int ringMin = 5;
    private int snoozeMin = 5;
    private String alarmTone = "t1";
    private boolean ringing = false;

    private final Runnable endOfRing = new Runnable() {
        public void run() { missed(); }
    };

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        if (intent.getStringExtra("id") != null) alarmId = intent.getStringExtra("id");
        if (intent.getStringExtra("label") != null) alarmLabel = intent.getStringExtra("label");
        ringMin = Math.max(1, intent.getIntExtra("ring", ringMin));
        snoozeMin = Math.max(1, intent.getIntExtra("snooze", snoozeMin));
        if (intent.getStringExtra("tone") != null) alarmTone = intent.getStringExtra("tone");

        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            silence();
            AlarmScheduler.cancelFor(this, alarmId);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_SNOOZE.equals(action)) {
            silence();
            // the original occurrence is done; the snooze is a single new deadline of its own
            AlarmScheduler.cancelFor(this, alarmId);
            AlarmScheduler.snooze(this, alarmId, alarmLabel, snoozeMin, ringMin, alarmTone);
            stopSelf();
            return START_NOT_STICKY;
        }
        startRinging();
        return START_NOT_STICKY;
    }

    private void startRinging() {
        createChannels();
        startForeground(NOTIF_RING, buildRing());
        ringing = true;
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
            lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ascend:alarm");
            lock.setReferenceCounted(false);
            lock.acquire(ringMin * 60000L + 120000L);
        }
        play();
        handler.removeCallbacks(endOfRing);
        handler.postDelayed(endOfRing, ringMin * 60000L);
    }

    private void play() {
        try {
            releasePlayer();
            String path = ToneLibrary.pathFor(this, alarmTone);
            String custom = "";
            if ("custom".equals(alarmTone)) {
                custom = getSharedPreferences(AlarmStore.PREFS, MODE_PRIVATE).getString("tone_uri_" + alarmId, "");
            }
            if (path.length() > 0 || custom.length() > 0 || TonePlayer.isBuiltIn(alarmTone)) {
                player = new MediaPlayer();
                player.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
                if (path.length() > 0) {
                    player.setDataSource(path);
                } else if (custom.length() > 0) {
                    player.setDataSource(this, android.net.Uri.parse(custom));
                } else {
                    AssetFileDescriptor afd = getResources().openRawResourceFd(TonePlayer.rawFor(alarmTone));
                    player.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                    afd.close();
                }
                player.setLooping(true);
                player.prepare();
                player.start();
                return;
            }
            /* the tone he chose is gone, so the phone's own alarm sound rings instead of silence */
            TonePlayer.systemDefault(this, true);
        } catch (Exception e) {
            player = null;
            TonePlayer.systemDefault(this, true);
        }
    }

    private void releasePlayer() {
        TonePlayer.stopSystem();
        try {
            if (player != null) {
                if (player.isPlaying()) player.stop();
                player.release();
            }
        } catch (Exception e) { /* already gone */ }
        player = null;
    }

    private void silence() {
        ringing = false;
        handler.removeCallbacks(endOfRing);
        releasePlayer();
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(NOTIF_RING);
        } catch (Exception e) { /* nothing posted */ }
        if (lock != null && lock.isHeld()) {
            try { lock.release(); } catch (Exception e) { /* already released */ }
        }
        lock = null;
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
    }

    /** the ring duration ran out with nobody there */
    private void missed() {
        String at = new SimpleDateFormat("HH:mm", Locale.US).format(new Date());
        silence();
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            Intent open = new Intent(this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pi = PendingIntent.getActivity(this, 91, open,
                    Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, CHANNEL_MISSED);
            else { b = new Notification.Builder(this); b.setPriority(Notification.PRIORITY_LOW); }
            b.setSmallIcon(R.drawable.ic_stat_ascend)
                    .setColor(0xFF7A22E0)
                    .setContentTitle(alarmLabel.length() > 0 ? alarmLabel : "المنبه")
                    .setContentText("رنّ الساعة " + at + " ولم يتم إيقافه")
                    .setStyle(new Notification.BigTextStyle().bigText("رنّ الساعة " + at + " ولم يتم إيقافه"))
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify(NOTIF_MISSED, b.build());
        } catch (Exception e) { /* the note is a courtesy, never a crash */ }
        stopSelf();
    }

    private Notification buildRing() {
        Intent full = new Intent(this, AlarmActivity.class);
        full.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        full.putExtra("id", alarmId);
        full.putExtra("label", alarmLabel);
        full.putExtra("snooze", snoozeMin);
        int f = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) f |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent fullPI = PendingIntent.getActivity(this, 92, full, f);

        Intent stop = new Intent(this, AlarmService.class).setAction(ACTION_STOP);
        stop.putExtra("id", alarmId);
        PendingIntent stopPI = PendingIntent.getService(this, 93, stop, f);

        Intent snooze = new Intent(this, AlarmService.class).setAction(ACTION_SNOOZE);
        snooze.putExtra("id", alarmId);
        snooze.putExtra("label", alarmLabel);
        snooze.putExtra("ring", ringMin);
        snooze.putExtra("snooze", snoozeMin);
        snooze.putExtra("tone", alarmTone);
        PendingIntent snoozePI = PendingIntent.getService(this, 94, snooze, f);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, ringChannel());
        else { b = new Notification.Builder(this); b.setPriority(Notification.PRIORITY_MAX); }
        b.setSmallIcon(R.drawable.ic_stat_ascend)
                .setColor(0xFF7A22E0)
                .setContentTitle(alarmLabel.length() > 0 ? alarmLabel : "المنبه")
                .setContentText("حان وقت الاستيقاظ")
                .setCategory(Notification.CATEGORY_ALARM)
                .setOngoing(true)
                .setAutoCancel(false)
                .setFullScreenIntent(fullPI, true)
                .setContentIntent(fullPI)
                .addAction(new Notification.Action.Builder(R.drawable.ic_stat_ascend, "إيقاف", stopPI).build())
                .addAction(new Notification.Action.Builder(R.drawable.ic_stat_ascend, "تأجيل", snoozePI).build());
        return b.build();
    }

    /** two channels, because bypassDnd cannot be changed once a channel exists */
    private String ringChannel() {
        boolean dnd = getSharedPreferences(AlarmStore.PREFS, MODE_PRIVATE).getBoolean("alarm_dnd", false);
        return dnd ? "alarm_ring_dnd" : CHANNEL_RING;
    }

    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;
        // the tone is played by this service, not by the notification, so the channel itself is silent
        boolean dnd = getSharedPreferences(AlarmStore.PREFS, MODE_PRIVATE).getBoolean("alarm_dnd", false);
        NotificationChannel ring = new NotificationChannel(ringChannel(), "المنبه", NotificationManager.IMPORTANCE_HIGH);
        ring.setDescription("منبه الاستيقاظ");
        ring.setSound(null, null);
        ring.enableVibration(true);
        ring.setVibrationPattern(new long[]{0, 400, 250, 400});
        ring.setBypassDnd(dnd);
        nm.createNotificationChannel(ring);

        NotificationChannel missed = new NotificationChannel(CHANNEL_MISSED, "منبه لم يتم إيقافه", NotificationManager.IMPORTANCE_LOW);
        missed.setDescription("ملاحظة أن المنبه رنّ ولم يتم إيقافه");
        missed.setSound(null, null);
        nm.createNotificationChannel(missed);
    }
}
