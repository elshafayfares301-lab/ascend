package com.fares.systemquests;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * The alarm screen. It comes up over the lock screen without unlocking, keeps the screen awake, and
 * carries the two things he needs at that hour: a big stop and a big snooze. It is drawn natively
 * rather than in the web view so it can appear in a fraction of a second, cold.
 */
public class AlarmActivity extends Activity {

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);

        String label = getIntent().getStringExtra("label");
        if (label == null) label = "";
        final String id = getIntent().getStringExtra("id") == null ? "" : getIntent().getStringExtra("id");
        // the snooze length is that alarm's own setting, five minutes unless he changed it
        final int snoozeMin = Math.max(1, getIntent().getIntExtra("snooze", 5));

        int pad = dp(24);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#03070D"));
        root.setPadding(pad, pad, pad, pad);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        TextView sys = new TextView(this);
        sys.setText("SYSTEM");
        sys.setTextColor(Color.parseColor("#7FD4FF"));
        sys.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        sys.setLetterSpacing(0.32f);
        sys.setGravity(Gravity.CENTER);
        root.addView(sys, wide());

        TextView time = new TextView(this);
        time.setText(new SimpleDateFormat("HH:mm", Locale.US).format(new Date()));
        time.setTextColor(Color.parseColor("#EAF7FF"));
        time.setTextSize(TypedValue.COMPLEX_UNIT_SP, 76);
        time.setTypeface(Typeface.create("sans-serif-light", Typeface.NORMAL));
        time.setGravity(Gravity.CENTER);
        time.setPadding(0, dp(10), 0, dp(4));
        root.addView(time, wide());

        TextView sub = new TextView(this);
        sub.setText(label.length() > 0 ? label : "حان وقت الاستيقاظ");
        sub.setTextColor(Color.parseColor("#BBDDF0"));
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, 0, 0, dp(28));
        root.addView(sub, wide());

        Button stop = new Button(this);
        stop.setText("إيقاف");
        stop.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        stop.setAllCaps(false);
        stop.setTextColor(Color.parseColor("#03121C"));
        stop.setBackgroundColor(Color.parseColor("#8AFFC0"));
        stop.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { send(AlarmService.ACTION_STOP, id); }
        });
        root.addView(stop, wide());

        Button snooze = new Button(this);
        snooze.setText("تأجيل " + snoozeMin + " دقائق");
        snooze.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        snooze.setAllCaps(false);
        snooze.setTextColor(Color.parseColor("#D6EEFF"));
        snooze.setBackgroundColor(Color.parseColor("#12293A"));
        LinearLayout.LayoutParams lp = wide();
        lp.topMargin = dp(12);
        snooze.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { send(AlarmService.ACTION_SNOOZE, id); }
        });
        root.addView(snooze, lp);

        setContentView(root);
    }

    /** the back button never ends an alarm: he has to say stop or snooze */
    @Override public void onBackPressed() { /* deliberately nothing */ }

    private void send(String action, String id) {
        Intent svc = new Intent(this, AlarmService.class).setAction(action);
        svc.putExtra("id", id);
        startService(svc);
        finish();
    }

    private LinearLayout.LayoutParams wide() {
        return new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(58));
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
