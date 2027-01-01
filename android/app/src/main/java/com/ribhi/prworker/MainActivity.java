package com.ribhi.prworker;

import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.widget.CheckBox;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import com.google.android.material.button.MaterialButton;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.DecimalFormat;
import java.text.DecimalFormatSymbols;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends AppCompatActivity {

    private static final String PREFS = "ribhi_prefs";
    private static final String PREF_URL = "server_url";
    private static final String PREF_KEY = "access_key";
    private static final long AUTO_REFRESH_MS = 15000L;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Set<Integer> selectedServices = new HashSet<>();
    private final List<Countdown> countdowns = new ArrayList<>();

    private TextView tvConnChip;
    private TextView tvBanner;
    private TextView tvSettingsHint;
    private TextView tvWorkerState;
    private TextView tvActiveCount;
    private TextView tvRecentTitle;
    private TextView tvAccountsSummary;
    private TextView tvFooter;
    private EditText etServerUrl;
    private EditText etAccessKey;
    private EditText etUsernames;
    private Spinner spPlatform;
    private MaterialButton btnRefresh;
    private MaterialButton btnSave;
    private MaterialButton btnStart;
    private MaterialButton btnStop;
    private MaterialButton btnPoll;
    private MaterialButton btnAddAccounts;
    private LinearLayout llServices;
    private LinearLayout llWorkerInfo;
    private LinearLayout llStats;
    private LinearLayout llActiveTasks;
    private LinearLayout llRecentTasks;
    private LinearLayout llAccountsList;
    private LinearLayout llEvents;

    private boolean busy = false;
    private boolean workerRunning = false;

    private interface ApiCallback {
        void onSuccess(JSONObject data);
        void onError(String code, JSONObject data);
    }

    private static final class Countdown {
        final TextView view;
        final long expiresAtMillis;

        Countdown(TextView view, long expiresAtMillis) {
            this.view = view;
            this.expiresAtMillis = expiresAtMillis;
        }
    }

    private final Runnable autoRefreshRunnable = new Runnable() {
        @Override
        public void run() {
            if (isConfigured()) {
                loadStatus(false);
                mainHandler.postDelayed(this, AUTO_REFRESH_MS);
            }
        }
    };

    private final Runnable tickRunnable = new Runnable() {
        @Override
        public void run() {
            long now = System.currentTimeMillis();
            for (Countdown c : countdowns) {
                long remaining = Math.max(0, (c.expiresAtMillis - now) / 1000);
                if (c.expiresAtMillis <= 0) {
                    c.view.setText("الوقت غير متاح");
                } else if (remaining > 0) {
                    c.view.setText("الوقت المتبقي: " + formatRemaining(remaining));
                } else {
                    c.view.setText("انتهى الوقت");
                }
            }
            mainHandler.postDelayed(this, 1000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        bindViews();

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        etServerUrl.setText(prefs.getString(PREF_URL, ""));
        etAccessKey.setText(prefs.getString(PREF_KEY, ""));

        btnSave.setOnClickListener(v -> saveSettings());
        btnRefresh.setOnClickListener(v -> {
            if (requireConfig()) {
                loadStatus(true);
            }
        });
        btnStart.setOnClickListener(v -> startWorker());
        btnStop.setOnClickListener(v -> stopWorker());
        btnPoll.setOnClickListener(v -> pollNow());
        btnAddAccounts.setOnClickListener(v -> addAccounts());

        updateWorkerButtons(false);
        tickRunnable.run();

        if (isConfigured()) {
            loadStatus(true);
        } else {
            showBanner("أدخل رابط الخادم ومفتاح وصول RIBHI ثم اضغط «حفظ والاتصال»");
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (isConfigured()) {
            mainHandler.removeCallbacks(autoRefreshRunnable);
            mainHandler.postDelayed(autoRefreshRunnable, AUTO_REFRESH_MS);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        mainHandler.removeCallbacks(autoRefreshRunnable);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        mainHandler.removeCallbacks(autoRefreshRunnable);
        mainHandler.removeCallbacks(tickRunnable);
        executor.shutdownNow();
    }

    private void bindViews() {
        tvConnChip = findViewById(R.id.tvConnChip);
        tvBanner = findViewById(R.id.tvBanner);
        tvSettingsHint = findViewById(R.id.tvSettingsHint);
        tvWorkerState = findViewById(R.id.tvWorkerState);
        tvActiveCount = findViewById(R.id.tvActiveCount);
        tvRecentTitle = findViewById(R.id.tvRecentTitle);
        tvAccountsSummary = findViewById(R.id.tvAccountsSummary);
        tvFooter = findViewById(R.id.tvFooter);
        etServerUrl = findViewById(R.id.etServerUrl);
        etAccessKey = findViewById(R.id.etAccessKey);
        etUsernames = findViewById(R.id.etUsernames);
        spPlatform = findViewById(R.id.spPlatform);
        btnRefresh = findViewById(R.id.btnRefresh);
        btnSave = findViewById(R.id.btnSave);
        btnStart = findViewById(R.id.btnStart);
        btnStop = findViewById(R.id.btnStop);
        btnPoll = findViewById(R.id.btnPoll);
        btnAddAccounts = findViewById(R.id.btnAddAccounts);
        llServices = findViewById(R.id.llServices);
        llWorkerInfo = findViewById(R.id.llWorkerInfo);
        llStats = findViewById(R.id.llStats);
        llActiveTasks = findViewById(R.id.llActiveTasks);
        llRecentTasks = findViewById(R.id.llRecentTasks);
        llAccountsList = findViewById(R.id.llAccountsList);
        llEvents = findViewById(R.id.llEvents);
    }

    // ---------- connection settings ----------

    private boolean isConfigured() {
        String url = etServerUrl.getText().toString().trim();
        String key = etAccessKey.getText().toString().trim();
        return url.startsWith("https://") && url.length() >= 12 && key.length() >= 8;
    }

    private boolean requireConfig() {
        if (isConfigured()) {
            return true;
        }
        showBanner("أكمل إعدادات الخادم (رابط HTTPS ومفتاح وصول RIBHI) ثم اضغط «حفظ والاتصال»");
        return false;
    }

    private void saveSettings() {
        String url = etServerUrl.getText().toString().trim();
        String key = etAccessKey.getText().toString().trim();
        if (!url.startsWith("https://") || url.length() < 12) {
            showBanner("رابط الخادم يجب أن يبدأ بـ https://");
            return;
        }
        if (key.length() < 8) {
            showBanner("مفتاح وصول RIBHI غير صالح (8 أحرف على الأقل)");
            return;
        }
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString(PREF_URL, url)
                .putString(PREF_KEY, key)
                .apply();
        hideBanner();
        selectedServices.clear();
        Toast.makeText(this, "تم حفظ الإعدادات", Toast.LENGTH_SHORT).show();
        loadStatus(true);
    }

    // ---------- network ----------

    private void callApi(final String method, final String path, final JSONObject body,
                         final ApiCallback cb) {
        final String baseUrl = etServerUrl.getText().toString().trim();
        final String key = etAccessKey.getText().toString().trim();
        if (!baseUrl.startsWith("https://") || key.length() < 8) {
            cb.onError("not_configured", null);
            return;
        }
        executor.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    ApiClient client = new ApiClient(baseUrl, key);
                    final JSONObject data = client.request(method, path, body);
                    mainHandler.post(() -> cb.onSuccess(data));
                } catch (final ApiClient.ApiException e) {
                    mainHandler.post(() -> cb.onError(e.code, e.data));
                } catch (Exception e) {
                    mainHandler.post(() -> cb.onError("network_error", null));
                }
            }
        });
    }

    private void loadStatus(boolean force) {
        if (!isConfigured() || busy) {
            return;
        }
        busy = true;
        String path = force ? "/api/status?refresh=1" : "/api/status";
        callApi("GET", path, null, new ApiCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                busy = false;
                hideBanner();
                applyStatus(data);
            }

            @Override
            public void onError(String code, JSONObject data) {
                busy = false;
                showBanner("تعذر تحديث الحالة: " + errorText(code));
                setChip("غير متصل", R.color.warn);
            }
        });
    }

    // ---------- rendering ----------

    private void applyStatus(JSONObject status) {
        if (status == null) {
            return;
        }
        JSONObject connection = status.optJSONObject("connection");
        JSONObject worker = status.optJSONObject("worker");
        JSONArray services = status.optJSONArray("services");
        JSONObject accounts = status.optJSONObject("accounts");
        JSONObject tasks = status.optJSONObject("tasks");
        JSONObject stats = status.optJSONObject("stats");
        JSONArray events = status.optJSONArray("events");

        renderConnection(connection);
        renderWorker(worker, services);
        renderStats(stats);
        renderTasks(tasks);
        renderAccounts(accounts);
        renderEvents(events);
    }

    private void renderConnection(JSONObject connection) {
        if (connection == null) {
            setChip("غير معروف", R.color.muted);
            return;
        }
        boolean tokenConfigured = connection.optBoolean("api_token_configured");
        boolean connected = connection.optBoolean("connected");
        String tokenError = connection.isNull("token_error") ? "" : connection.optString("token_error", "");
        String servicesError = connection.isNull("services_error") ? "" : connection.optString("services_error", "");
        JSONObject upstream = connection.optJSONObject("upstream");

        if (connected) {
            setChip("متصل بـ PR.SOCIAL", R.color.success);
        } else if (!tokenConfigured) {
            setChip("مفتاح PR.SOCIAL غير مُعد", R.color.warn);
            showBanner("مفتاح PR.SOCIAL غير مُعد على الخادم (PR_SOCIAL_API_TOKEN)");
        } else if (!tokenError.isEmpty() || "api_token_invalid".equals(tokenError)) {
            setChip("مفتاح PR.SOCIAL غير صالح", R.color.danger);
            showBanner("PR.SOCIAL رفض مفتاح API — راجع السر PR_SOCIAL_API_TOKEN في إعدادات الاستضافة");
        } else if (!servicesError.isEmpty()) {
            setChip("تعذر الوصول إلى PR.SOCIAL", R.color.warn);
            showBanner("تعذر جلب خدمات PR.SOCIAL: " + errorText(servicesError));
        } else {
            setChip("غير متصل", R.color.warn);
        }

        llWorkerInfo.removeAllViews();
        addInfoRow("واجهة PR.SOCIAL الرسمية", upstream != null && upstream.optBoolean("ok")
                ? "متصلة (الإصدار " + upstream.optString("version", "?") + ")"
                : "غير متصلة");
        addInfoRow("المفتاح", tokenConfigured ? "مُعد على الخادم (مخفي)" : "غير مُعد");
        addInfoRow("آخر فحص", formatTime(connection.optString("checked_at", "")));
    }

    private void renderWorker(JSONObject worker, JSONArray services) {
        if (worker == null) {
            worker = new JSONObject();
        }
        workerRunning = worker.optBoolean("running");
        tvWorkerState.setText(workerRunning ? "يعمل" : "متوقف");
        tvWorkerState.setTextColor(getColor(workerRunning ? R.color.success : R.color.warn));

        if (selectedServices.isEmpty()) {
            JSONArray selected = worker.optJSONArray("selected_services");
            if (selected != null) {
                for (int i = 0; i < selected.length(); i++) {
                    int id = selected.optInt(i, 0);
                    if (id > 0) {
                        selectedServices.add(id);
                    }
                }
            }
        }

        llServices.removeAllViews();
        Set<Integer> authorized = new HashSet<>();
        if (services != null && services.length() > 0) {
            for (int i = 0; i < services.length(); i++) {
                JSONObject svc = services.optJSONObject(i);
                if (svc == null) {
                    continue;
                }
                final int id = svc.optInt("service_id", 0);
                if (id <= 0) {
                    continue;
                }
                authorized.add(id);
                String name = svc.optString("name", "خدمة");
                String platform = svc.optString("platform", "");
                String action = svc.optString("action", "");
                double reward = svc.optDouble("reward", 0);

                final CheckBox cb = new CheckBox(this);
                cb.setText("#" + id + " " + name + " — " + platform + "/" + action
                        + " — مكافأة " + formatMoney(reward));
                cb.setTextColor(getColor(R.color.text));
                cb.setTextSize(13f);
                cb.setPadding(dp(4), dp(6), dp(4), dp(6));
                cb.setChecked(selectedServices.contains(id));
                cb.setOnCheckedChangeListener(new CompoundButton.OnCheckedChangeListener() {
                    @Override
                    public void onCheckedChanged(CompoundButton buttonView, boolean isChecked) {
                        if (isChecked) {
                            selectedServices.add(id);
                        } else {
                            selectedServices.remove(id);
                        }
                        updateWorkerButtons(workerRunning);
                    }
                });
                llServices.addView(cb);
            }
        } else {
            TextView empty = new TextView(this);
            String err = !worker.isNull("last_poll_error") ? worker.optString("last_poll_error", "") : "";
            empty.setText(err.isEmpty()
                    ? "لا توجد خدمات متاحة من PR.SOCIAL حالياً"
                    : "تعذر جلب الخدمات: " + errorText(err));
            empty.setTextColor(getColor(R.color.muted));
            empty.setTextSize(13f);
            llServices.addView(empty);
        }
        selectedServices.retainAll(authorized);

        long intervalSec = Math.max(1, worker.optLong("poll_interval_ms", 0) / 1000);
        String lastError = worker.isNull("last_poll_error") ? "" : worker.optString("last_poll_error", "");
        addInfoRow("فترة الجلب التلقائي", intervalSec + " ثانية");
        addInfoRow("آخر جلب", formatTime(worker.optString("last_poll_at", "")));
        addInfoRow("الجلب القادم", formatTime(worker.optString("next_poll_at", "")));
        addInfoRow("آخر خطأ في الجلب", lastError.isEmpty() ? "لا يوجد" : errorText(lastError));

        JSONArray cooldowns = worker.optJSONArray("cooldowns");
        if (cooldowns != null && cooldowns.length() > 0) {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < cooldowns.length(); i++) {
                JSONObject cd = cooldowns.optJSONObject(i);
                if (cd == null) {
                    continue;
                }
                if (sb.length() > 0) {
                    sb.append("، ");
                }
                sb.append('#').append(cd.optInt("service_id", 0))
                        .append(" بعد ").append(cd.optLong("retry_after_sec", 0)).append(" ث");
            }
            addInfoRow("انتظار مؤقت (PR.SOCIAL)", sb.toString());
        }

        updateWorkerButtons(workerRunning);
    }

    private void updateWorkerButtons(boolean running) {
        btnStart.setEnabled(!running && !selectedServices.isEmpty());
        btnStop.setEnabled(running);
        btnPoll.setEnabled(running);
        btnAddAccounts.setEnabled(true);
        btnRefresh.setEnabled(!busy);
    }

    private void renderStats(JSONObject stats) {
        llStats.removeAllViews();
        if (stats == null) {
            return;
        }
        addStatRow(
                statBox("مهام جُلبت", String.valueOf(stats.optInt("tasks_taken", 0))),
                statBox("مهام مؤكدة", String.valueOf(stats.optInt("tasks_reported", 0))));
        addStatRow(
                statBox("قيد الفحص", String.valueOf(stats.optInt("tasks_on_check", 0))),
                statBox("تم تجاهلها", String.valueOf(stats.optInt("tasks_ignored", 0))));
        addStatRow(
                statBox("الأرباح المؤكدة", formatMoney(stats.optDouble("earned_total", 0))),
                statBox("بانتظار التأكيد", formatMoney(stats.optDouble("earned_pending", 0))));
        addStatRow(
                statBox("دورات الجلب", String.valueOf(stats.optInt("polls", 0))),
                statBox("الخدمات المختارة", String.valueOf(selectedServices.size())));
    }

    private void renderTasks(JSONObject tasks) {
        llActiveTasks.removeAllViews();
        llRecentTasks.removeAllViews();
        countdowns.clear();
        if (tasks == null) {
            tvActiveCount.setText("0");
            return;
        }
        JSONArray active = tasks.optJSONArray("active");
        JSONArray recent = tasks.optJSONArray("recent");

        int activeCount = active == null ? 0 : active.length();
        tvActiveCount.setText(String.valueOf(activeCount));

        if (activeCount == 0) {
            TextView empty = new TextView(this);
            empty.setText(workerRunning
                    ? "لا توجد مهام نشطة حالياً — سيتم جلب مهام جديدة تلقائياً"
                    : "لا توجد مهام نشطة — شغّل الجلب لاستلام المهام");
            empty.setTextColor(getColor(R.color.muted));
            empty.setTextSize(13f);
            llActiveTasks.addView(empty);
        } else {
            for (int i = 0; i < active.length(); i++) {
                JSONObject task = active.optJSONObject(i);
                if (task != null) {
                    llActiveTasks.addView(buildTaskCard(task, true));
                }
            }
        }

        int shown = 0;
        if (recent != null) {
            for (int i = 0; i < recent.length() && shown < 12; i++) {
                JSONObject task = recent.optJSONObject(i);
                if (task == null) {
                    continue;
                }
                String st = task.optString("status", "");
                if ("taken".equals(st) || "on_check".equals(st)) {
                    continue;
                }
                llRecentTasks.addView(buildTaskCard(task, false));
                shown += 1;
            }
        }
        if (shown == 0) {
            TextView empty = new TextView(this);
            empty.setText("لا توجد نتائج سابقة بعد");
            empty.setTextColor(getColor(R.color.muted));
            empty.setTextSize(13f);
            llRecentTasks.addView(empty);
        }
        tvRecentTitle.setText("آخر المهام (" + shown + ")");
    }

    private View buildTaskCard(JSONObject task, boolean activeSection) {
        final int orderId = task.optInt("order_id", 0);
        final String account = task.optString("account", "");
        String status = task.optString("status", "");
        String serviceName = task.optString("service_name", "");
        String platform = task.optString("platform", "");
        String action = task.optString("action", "");
        String actionLabel = task.optString("action_label", "");
        String taskType = task.optString("task_type", "");
        String targetAccount = task.optString("target_account", account);
        String message = task.optString("message", "");
        String outcome = task.optString("outcome", "");
        String url = task.optString("url", "");
        double reward = task.optDouble("reward", 0);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackgroundResource(R.drawable.bg_item);
        card.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cardLp.topMargin = dp(8);
        card.setLayoutParams(cardLp);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(android.view.Gravity.CENTER_VERTICAL);

        TextView title = new TextView(this);
        String svcLabel = serviceName.isEmpty() ? ("خدمة #" + task.optInt("service_id", 0)) : serviceName;
        String typeText = actionLabel.isEmpty()
                ? (taskType.isEmpty() ? action : taskType)
                : actionLabel;
        title.setText("مهمة #" + orderId + " — " + svcLabel
                + (typeText.isEmpty() ? "" : " (" + typeText + ")"));
        title.setTextColor(getColor(R.color.text));
        title.setTextSize(14f);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView chip = new TextView(this);
        chip.setText(statusLabel(status));
        chip.setTextColor(getColor(statusColor(status)));
        chip.setTextSize(12f);
        chip.setPadding(dp(8), dp(2), dp(8), dp(2));
        chip.setBackgroundResource(R.drawable.bg_input);
        header.addView(chip);
        card.addView(header);

        TextView meta = new TextView(this);
        String metaText = "الحساب المستهدف: @" + targetAccount
                + (taskType.isEmpty() ? "" : "  •  النوع: " + taskType)
                + "  •  المكافأة: " + formatMoney(reward)
                + (platform.isEmpty() ? "" : "\nالمنصة: " + platform);
        meta.setText(metaText);
        meta.setTextColor(getColor(R.color.muted));
        meta.setTextSize(12f);
        meta.setPadding(0, dp(4), 0, 0);
        card.addView(meta);

        if (activeSection) {
            final TextView timer = new TextView(this);
            long expiresAt = parseIsoMillis(task.optString("expires_at", ""));
            if (expiresAt > 0) {
                countdowns.add(new Countdown(timer, expiresAt));
                timer.setTextColor(getColor(R.color.warn));
            } else {
                countdowns.add(new Countdown(timer, 0));
                timer.setTextColor(getColor(R.color.muted));
            }
            timer.setTextSize(12f);
            card.addView(timer);
        }

        if (!message.isEmpty() && !"null".equals(message)) {
            TextView msgView = new TextView(this);
            msgView.setText("ملاحظة: " + (outcome.isEmpty() ? message : message + " (" + outcome + ")"));
            msgView.setTextColor(getColor(R.color.text));
            msgView.setTextSize(12f);
            msgView.setPadding(0, dp(4), 0, 0);
            card.addView(msgView);
        }

        if (url.startsWith("https://") || url.startsWith("http://")) {
            final String target = url;
            TextView link = new TextView(this);
            link.setText("فتح رابط المهمة");
            link.setTextColor(getColor(R.color.primary));
            link.setTextSize(12f);
            link.setPadding(0, dp(4), 0, 0);
            link.setOnClickListener(v -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(target)));
                } catch (Exception ignored) {
                    // no browser available
                }
            });
            card.addView(link);
        }

        if (activeSection && "taken".equals(status)) {
            LinearLayout actions = new LinearLayout(this);
            actions.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rowLp.topMargin = dp(8);
            actions.setLayoutParams(rowLp);

            MaterialButton report = smallTaskButton("تأكيد الإنجاز", R.color.primary, R.color.white);
            report.setOnClickListener(v -> taskAction(orderId, account, "report"));
            actions.addView(report, weightedButtonLp(1));

            MaterialButton check = smallTaskButton("فحص الحالة", R.color.card, R.color.text);
            check.setOnClickListener(v -> taskAction(orderId, account, "check"));
            actions.addView(check, weightedButtonLp(1));

            MaterialButton ignore = smallTaskButton("تجاهل", R.color.danger, R.color.white);
            ignore.setOnClickListener(v -> taskAction(orderId, account, "ignore"));
            actions.addView(ignore, weightedButtonLp(1));

            card.addView(actions);
        }
        return card;
    }

    private MaterialButton smallTaskButton(String text, int bgColor, int textColor) {
        MaterialButton btn = new MaterialButton(this);
        btn.setText(text);
        btn.setTextSize(11f);
        btn.setAllCaps(false);
        btn.setTextColor(getColor(textColor));
        btn.setBackgroundTintList(ColorStateList.valueOf(getColor(bgColor)));
        btn.setMinHeight(dp(40));
        btn.setPadding(dp(4), 0, dp(4), 0);
        return btn;
    }

    private LinearLayout.LayoutParams weightedButtonLp(int weight) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, weight);
        lp.setMargins(dp(3), 0, dp(3), 0);
        return lp;
    }

    private void renderAccounts(JSONObject accounts) {
        llAccountsList.removeAllViews();
        if (accounts == null) {
            tvAccountsSummary.setText("—");
            return;
        }
        JSONObject summary = accounts.optJSONObject("summary");
        int total = summary != null ? summary.optInt("total", 0) : 0;
        int eligible = summary != null ? summary.optInt("eligible", 0) : 0;
        int active = summary != null ? summary.optInt("active", 0) : 0;
        int passed = summary != null ? summary.optInt("passed", 0) : 0;
        tvAccountsSummary.setText("الكل: " + total + " • مفعّل: " + eligible
                + " • نشط: " + active + " • ناجح: " + passed);

        String error = accounts.isNull("error") ? "" : accounts.optString("error", "");
        if (!error.isEmpty()) {
            addAccountRow(0, -1, "تعذر جلب الحسابات: " + errorText(error), null);
        }

        if (summary != null) {
            addAccountRow(0, -1,
                    "قيد الفحص: " + summary.optInt("pending", 0)
                            + " • فاشلة: " + summary.optInt("failed", 0)
                            + " • متجاهلة: " + summary.optInt("skipped", 0)
                            + " • غير مفحوصة: " + summary.optInt("unchecked", 0),
                    null);
        }

        JSONArray items = accounts.optJSONArray("items");
        if (items != null) {
            if (items.length() == 0) {
                TextView empty = new TextView(this);
                empty.setText("لا توجد حسابات مرتبطة بعد — أضف حساباً من الأسفل");
                empty.setTextColor(getColor(R.color.muted));
                empty.setTextSize(13f);
                empty.setPadding(0, dp(6), 0, 0);
                llAccountsList.addView(empty);
            }
            for (int i = 0; i < items.length(); i++) {
                Object raw = items.opt(i);
                if (raw instanceof JSONObject) {
                    JSONObject item = (JSONObject) raw;
                    String username = item.optString("target_account",
                            item.optString("username",
                                    item.optString("account", item.optString("name", ""))));
                    String platform = item.optString("platform", "");
                    String status = item.optString("status", "");
                    String checkStatus = item.optString("check_status", "");
                    String stateLabel = item.optString("state_label", "");
                    boolean eligible = item.optBoolean("eligible", false);
                    JSONObject st = item.optJSONObject("stats");
                    String line = (eligible ? "✓ " : "! ")
                            + (platform.isEmpty() ? "@" + username : platform + " • @" + username);
                    String badge = stateLabel.isEmpty()
                            ? (status.isEmpty() && checkStatus.isEmpty()
                                    ? ""
                                    : (" — " + status + (checkStatus.isEmpty() ? "" : " / " + checkStatus)))
                            : " — " + stateLabel;
                    String extra = "\nمهام: " + (st != null ? st.optInt("taken", 0) : 0)
                            + " • مؤكدة: " + (st != null ? st.optInt("reported", 0) : 0)
                            + " • فحص: " + (st != null ? st.optInt("on_check", 0) : 0)
                            + " • فشل: " + (st != null ? st.optInt("failed", 0) : 0)
                            + " • مكررة: " + (st != null ? st.optInt("duplicates", 0) : 0)
                            + " • نشطة الآن: " + item.optInt("active_tasks", 0)
                            + " • أرباح: " + formatMoney(st != null ? st.optDouble("earned_total", 0) : 0);
                    JSONObject limits = item.optJSONObject("limits");
                    if (limits != null) {
                        JSONObject like = limits.optJSONObject("like");
                        JSONObject follow = limits.optJSONObject("follow");
                        extra += "\nحدود الإعجاب: " + limitLine(like)
                                + " • حدود المتابعة: " + limitLine(follow);
                    }
                    addAccountRow(0, -1, line + badge + extra, null);
                } else if (raw instanceof String) {
                    addAccountRow(0, -1, "@" + raw, null);
                }
            }
        }
    }

    private String limitLine(JSONObject limit) {
        if (limit == null) return "—";
        int wait = limit.optInt("wait", 0);
        String state = limit.optString("limit", "");
        if (wait > 0) return "انتظار " + wait + " ث" + (state.isEmpty() ? "" : " (" + state + ")");
        return state.isEmpty() ? "متاح الآن" : "متاح الآن (" + state + ")";
    }

    private void addAccountRow(int orderId, int index, String text, String badge) {
        TextView row = new TextView(this);
        row.setText(text);
        row.setTextColor(getColor(R.color.text));
        row.setTextSize(13f);
        row.setBackgroundResource(R.drawable.bg_input);
        row.setPadding(dp(10), dp(8), dp(10), dp(8));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(6);
        row.setLayoutParams(lp);
        llAccountsList.addView(row);
    }

    private void renderEvents(JSONArray events) {
        llEvents.removeAllViews();
        if (events == null || events.length() == 0) {
            TextView empty = new TextView(this);
            empty.setText("لا توجد أحداث بعد");
            empty.setTextColor(getColor(R.color.muted));
            empty.setTextSize(13f);
            llEvents.addView(empty);
            return;
        }
        int limit = Math.min(events.length(), 12);
        for (int i = 0; i < limit; i++) {
            JSONObject ev = events.optJSONObject(i);
            if (ev == null) {
                continue;
            }
            String at = formatTime(ev.optString("at", ev.optString("time", "")));
            String message = ev.optString("message", ev.optString("kind", ""));
            TextView row = new TextView(this);
            row.setText("• " + at + " — " + message);
            row.setTextColor(getColor(i == 0 ? R.color.text : R.color.muted));
            row.setTextSize(12f);
            row.setPadding(0, dp(4), 0, dp(4));
            llEvents.addView(row);
        }
    }

    // ---------- actions ----------

    private void startWorker() {
        if (selectedServices.isEmpty()) {
            showBanner("اختر خدمة مصرح بها واحدة على الأقل من قائمة الخدمات الرسمية");
            return;
        }
        JSONArray ids = new JSONArray();
        for (Integer id : selectedServices) {
            ids.put(id);
        }
        JSONObject body = new JSONObject();
        try {
            body.put("service_ids", ids);
        } catch (Exception ignored) {
            // never happens
        }
        callApi("POST", "/api/worker/start", body, new ApiCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                applyStatus(extractStatus(data));
                hideBanner();
                Toast.makeText(MainActivity.this, "تم تشغيل جلب المهام", Toast.LENGTH_SHORT).show();
            }

            @Override
            public void onError(String code, JSONObject data) {
                showBanner("تعذر تشغيل الجلب: " + errorText(code));
            }
        });
    }

    private void stopWorker() {
        callApi("POST", "/api/worker/stop", new JSONObject(), new ApiCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                applyStatus(extractStatus(data));
                Toast.makeText(MainActivity.this, "تم إيقاف جلب المهام", Toast.LENGTH_SHORT).show();
            }

            @Override
            public void onError(String code, JSONObject data) {
                showBanner("تعذر الإيقاف: " + errorText(code));
            }
        });
    }

    private void pollNow() {
        busy = true;
        callApi("POST", "/api/worker/poll", new JSONObject(), new ApiCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                busy = false;
                JSONObject status = data.optJSONObject("status");
                if (status != null) {
                    applyStatus(status);
                }
                JSONObject result = data.optJSONObject("result");
                int issued = result != null ? result.optInt("issued", result.optInt("taken", 0)) : 0;
                Toast.makeText(MainActivity.this,
                        "تمت دورة الجلب — مهام جديدة: " + issued, Toast.LENGTH_SHORT).show();
            }

            @Override
            public void onError(String code, JSONObject data) {
                busy = false;
                showBanner("تعذر جلب المهام: " + errorText(code));
            }
        });
    }

    private void taskAction(final int orderId, final String account, final String action) {
        if ("ignore".equals(action)) {
            new AlertDialog.Builder(this)
                    .setTitle("تجاهل المهمة")
                    .setMessage("سيتم تجاهل المهمة #" + orderId + " للحساب @" + account
                            + " ولن تُحتسب أرباحها.")
                    .setNegativeButton("إلغاء", null)
                    .setPositiveButton("تجاهل", (dialog, which) ->
                            sendTaskAction(orderId, account, action))
                    .show();
            return;
        }
        String title = "report".equals(action) ? "تأكيد الإنجاز" : "فحص الحالة";
        new AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage("هل نفّذت المهمة #" + orderId + " فعلياً على الحساب @" + account
                        + "؟\n\nسيُرسل التأكيد إلى PR.SOCIAL كتنفيذ حقيقي.")
                .setNegativeButton("إلغاء", null)
                .setPositiveButton("نعم، نفّذت", (dialog, which) ->
                        sendTaskAction(orderId, account, action))
                .show();
    }

    private void sendTaskAction(final int orderId, final String account, final String action) {
        String label;
        if ("report".equals(action)) {
            label = "تأكيد الإنجاز";
        } else if ("check".equals(action)) {
            label = "فحص الحالة";
        } else {
            label = "التجاهل";
        }
        String path = "/api/tasks/" + orderId + "/" + Uri.encode(account) + "/" + action;
        JSONObject body = new JSONObject();
        try {
            if (!"ignore".equals(action)) {
                body.put("executed", true);
                body.put("account", account);
            }
        } catch (Exception ignored) {
            // never happens
        }
        callApi("POST", path, body, new ApiCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                Toast.makeText(MainActivity.this, "تم: " + label, Toast.LENGTH_SHORT).show();
                loadStatus(false);
            }

            @Override
            public void onError(String code, JSONObject data) {
                showBanner("تعذر " + label + ": " + errorText(code));
                loadStatus(false);
            }
        });
    }

    private void addAccounts() {
        String text = etUsernames.getText().toString();
        JSONArray usernames = new JSONArray();
        for (String line : text.split("\\r?\\n")) {
            String name = line.trim();
            if (!name.isEmpty()) {
                usernames.put(name);
            }
        }
        if (usernames.length() == 0) {
            showBanner("أدخل اسم مستخدم واحداً على الأقل (اسم في كل سطر)");
            return;
        }
        Object platformObj = spPlatform.getSelectedItem();
        String platform = platformObj == null ? "instagram" : platformObj.toString();
        JSONObject body = new JSONObject();
        try {
            body.put("platform", platform);
            body.put("usernames", usernames);
        } catch (Exception ignored) {
            // never happens
        }
        callApi("POST", "/api/accounts/add", body, new ApiCallback() {
            @Override
            public void onSuccess(JSONObject data) {
                hideBanner();
                etUsernames.setText("");
                JSONObject accounts = data.optJSONObject("accounts");
                if (accounts != null) {
                    renderAccounts(accounts);
                }
                Toast.makeText(MainActivity.this,
                        "تم إرسال الحسابات إلى PR.SOCIAL", Toast.LENGTH_SHORT).show();
            }

            @Override
            public void onError(String code, JSONObject data) {
                showBanner("تعذر ربط الحسابات: " + errorText(code));
            }
        });
    }

    // ---------- helpers ----------

    private JSONObject extractStatus(JSONObject data) {
        if (data == null) {
            return null;
        }
        JSONObject status = data.optJSONObject("status");
        if (status != null) {
            return status;
        }
        if (data.has("worker") || data.has("connection")) {
            return data;
        }
        return null;
    }

    private void setChip(String text, int colorRes) {
        tvConnChip.setText(text);
        tvConnChip.setTextColor(getColor(colorRes));
    }

    private void showBanner(String text) {
        tvBanner.setText(text);
        tvBanner.setVisibility(View.VISIBLE);
    }

    private void hideBanner() {
        tvBanner.setVisibility(View.GONE);
    }

    private String statusLabel(String status) {
        if ("taken".equals(status)) return "قيد التنفيذ";
        if ("on_check".equals(status)) return "قيد الفحص";
        if ("reported".equals(status)) return "مؤكدة";
        if ("ignored".equals(status)) return "متجاهلة";
        if ("expired".equals(status)) return "منتهية";
        return status == null || status.isEmpty() ? "غير معروف" : status;
    }

    private int statusColor(String status) {
        if ("reported".equals(status)) return R.color.success;
        if ("on_check".equals(status)) return R.color.primary;
        if ("taken".equals(status)) return R.color.warn;
        if ("ignored".equals(status)) return R.color.muted;
        if ("expired".equals(status)) return R.color.danger;
        return R.color.muted;
    }

    private void addInfoRow(String label, String value) {
        TextView row = new TextView(this);
        row.setText(label + ": " + value);
        row.setTextColor(getColor(R.color.text));
        row.setTextSize(13f);
        row.setPadding(0, dp(4), 0, dp(4));
        llWorkerInfo.addView(row);
    }

    private void addStatRow(View left, View right) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(8);
        row.setLayoutParams(lp);
        LinearLayout.LayoutParams itemLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        itemLp.setMargins(dp(4), 0, dp(4), 0);
        row.addView(left, itemLp);
        LinearLayout.LayoutParams itemLp2 = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        itemLp2.setMargins(dp(4), 0, dp(4), 0);
        row.addView(right, itemLp2);
        llStats.addView(row);
    }

    private View statBox(String label, String value) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackgroundResource(R.drawable.bg_item);
        box.setPadding(dp(12), dp(10), dp(12), dp(10));

        TextView labelView = new TextView(this);
        labelView.setText(label);
        labelView.setTextColor(getColor(R.color.muted));
        labelView.setTextSize(12f);
        box.addView(labelView);

        TextView valueView = new TextView(this);
        valueView.setText(value);
        valueView.setTextColor(getColor(R.color.text));
        valueView.setTextSize(18f);
        valueView.setTypeface(null, android.graphics.Typeface.BOLD);
        box.addView(valueView);
        return box;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private String formatMoney(double amount) {
        DecimalFormat df = new DecimalFormat("0.######",
                DecimalFormatSymbols.getInstance(Locale.US));
        return "$" + df.format(amount);
    }

    private String formatRemaining(long seconds) {
        long h = seconds / 3600;
        long m = (seconds % 3600) / 60;
        long s = seconds % 60;
        if (h > 0) {
            return h + "س " + m + "د";
        }
        if (m > 0) {
            return m + "د " + s + "ث";
        }
        return s + "ث";
    }

    private long parseIsoMillis(String iso) {
        if (iso == null || iso.isEmpty()) {
            return 0;
        }
        try {
            return Instant.parse(iso).toEpochMilli();
        } catch (Exception ignored) {
            return 0;
        }
    }

    private String formatTime(String iso) {
        long millis = parseIsoMillis(iso);
        if (millis <= 0) {
            return "—";
        }
        try {
            DateTimeFormatter formatter = DateTimeFormatter.ofPattern("HH:mm:ss")
                    .withZone(ZoneId.systemDefault());
            return formatter.format(Instant.ofEpochMilli(millis));
        } catch (Exception ignored) {
            return "—";
        }
    }

    private String errorText(String code) {
        if (code == null) {
            return "خطأ غير معروف";
        }
        switch (code) {
            case "not_configured":
            case "unauthorized":
                return "مفتاح وصول RIBHI غير صحيح أو غير مُعد — راجع الإعدادات";
            case "ribhi_access_key_not_configured":
                return "الخادم يحتاج إعداد RIBHI_ACCESS_KEY";
            case "pr_social_token_not_configured":
            case "api_token_missing":
                return "مفتاح PR.SOCIAL غير مُعد على الخادم (PR_SOCIAL_API_TOKEN)";
            case "api_token_invalid":
                return "مفتاح PR.SOCIAL غير صالح";
            case "unauthorized_service":
                return "خدمة غير مصرح بها — اختر من الخدمات المتاحة فقط";
            case "service_ids_required":
                return "اختر خدمة واحدة على الأقل";
            case "worker_not_running":
                return "عامل الجلب متوقف — شغّله أولاً";
            case "task_expired":
                return "انتهت صلاحية المهمة";
            case "wrong_target_account":
                return "تأكيد التنفيذ مطلوب قبل إرسال Report/Check";
            }
            if ("execution_confirmation_required".equals(code)) {
                return "تأكيد التنفيذ مطلوب — نفّذ المهمة فعلياً ثم اضغط تأكيد الإنجاز";
            }
            if ("wrong_target_account".equals(code)) {
                return "المهمة تخص حساباً مستهدفاً آخر — لا يمكن تنفيذها على هذا الحساب";
            case "task_busy":
                return "عملية على هذه المهمة قيد التنفيذ بالفعل";
            case "task_not_active":
                return "المهمة لم تعد نشطة";
            case "task_not_found":
                return "لم يعثر الخادم على المهمة";
            case "order_not_taken":
                return "المهمة لم تعد محجوزة لدى PR.SOCIAL";
            case "completion_not_registered":
                return "PR.SOCIAL لم يسجل الإنجاز بعد — أعد المحاولة لاحقاً";
            case "platform_invalid":
                return "المنصة غير صالحة";
            case "usernames_required":
                return "أدخل اسم مستخدم واحداً على الأقل";
            case "too_many_accounts":
                return "عدد الحسابات كبير جداً";
            case "https_required":
                return "يجب استخدام رابط HTTPS";
            case "network_error":
                return "تعذر الوصول إلى الخادم — تحقق من الإنترنت والرابط";
            case "empty":
                return "لا توجد مهام متاحة حالياً";
            case "flood":
            case "retry_after":
                return "PR.SOCIAL طلب الانتظار قليلاً قبل المحاولة مجدداً";
            case "upstream_unreachable":
            case "upstream_error":
            case "upstream_timeout":
            case "upstream_bad_response":
                return "تعذر الاتصال بخدمة PR.SOCIAL";
            default:
                return code;
        }
    }
}
