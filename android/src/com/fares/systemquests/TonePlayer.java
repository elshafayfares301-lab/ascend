package com.fares.systemquests;

import android.content.Context;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;

/**
 * Plays a sound once so he can hear it before choosing, and answers what a tone id means: a sound he
 * added from his phone, one of the tones that ship inside the app, or the phone's own alarm sound.
 */
class TonePlayer {

    private static MediaPlayer mp;
    private static Ringtone rn;
    private static final Handler H = new Handler(Looper.getMainLooper());
    private static final Runnable STOP = new Runnable() { public void run() { stop(); } };

    static int rawFor(String tone) {
        if ("t2".equals(tone)) return R.raw.t2;
        if ("t3".equals(tone)) return R.raw.t3;
        if ("t4".equals(tone)) return R.raw.t4;
        if ("t5".equals(tone)) return R.raw.t5;
        if ("t6".equals(tone)) return R.raw.t6;
        if ("t7".equals(tone)) return R.raw.t7;
        return R.raw.t1;
    }

    static boolean isBuiltIn(String tone) {
        return tone != null && tone.length() == 2 && tone.charAt(0) == 't'
                && tone.charAt(1) >= '1' && tone.charAt(1) <= '7';
    }

    /** the phone's own alarm sound; false only when the phone has none at all */
    static boolean systemDefault(Context c, boolean loop) {
        try {
            Uri u = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (u == null) u = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (u == null) return false;
            Ringtone r = RingtoneManager.getRingtone(c, u);
            if (r == null) return false;
            if (Build.VERSION.SDK_INT >= 28) r.setLooping(loop);
            r.play();
            rn = r;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static void stopSystem() {
        try {
            if (rn != null && rn.isPlaying()) rn.stop();
        } catch (Exception e) { /* already gone */ }
        rn = null;
    }

    static void play(Context c, String tone, String alarmId) {
        stop();
        String path = ToneLibrary.pathFor(c, tone);
        String uri = "";
        if (path.length() == 0 && "custom".equals(tone)) {
            uri = c.getSharedPreferences(AlarmStore.PREFS, Context.MODE_PRIVATE)
                    .getString("tone_uri_" + alarmId, "");
        }
        try {
            if (path.length() == 0 && uri.length() == 0 && !isBuiltIn(tone)) {
                /* nothing of his to play here, so he hears what will actually ring */
                systemDefault(c, false);
                H.removeCallbacks(STOP);
                H.postDelayed(STOP, 6000);
                return;
            }
            MediaPlayer p = new MediaPlayer();
            p.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build());
            if (path.length() > 0) {
                p.setDataSource(path);
            } else if (uri.length() > 0) {
                p.setDataSource(c, Uri.parse(uri));
            } else {
                android.content.res.AssetFileDescriptor afd = c.getResources().openRawResourceFd(rawFor(tone));
                p.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
                afd.close();
            }
            p.setLooping(false);
            p.prepare();
            p.start();
            mp = p;
            H.removeCallbacks(STOP);
            H.postDelayed(STOP, 6000);
        } catch (Exception e) {
            mp = null;
            systemDefault(c, false);
            H.removeCallbacks(STOP);
            H.postDelayed(STOP, 6000);
        }
    }

    static void stop() {
        H.removeCallbacks(STOP);
        try {
            if (mp != null) {
                if (mp.isPlaying()) mp.stop();
                mp.release();
            }
        } catch (Exception e) { /* already gone */ }
        mp = null;
        stopSystem();
    }

    static String displayName(Context c, Uri u) {
        try {
            Cursor cur = c.getContentResolver().query(u, null, null, null, null);
            if (cur != null) {
                try {
                    if (cur.moveToFirst()) {
                        int i = cur.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (i >= 0) {
                            String n = cur.getString(i);
                            if (n != null && n.length() > 0) return n;
                        }
                    }
                } finally { cur.close(); }
            }
        } catch (Exception e) { /* fall through to the path */ }
        String last = u.getLastPathSegment();
        return last == null ? "" : last;
    }
}
