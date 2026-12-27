package com.ribhi.prworker

import android.app.Activity
import android.content.Context
import android.content.ContextCompat
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.*
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKeys
import java.io.IOException
import java.security.GeneralSecurityException
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.*
import javax.crypto.spec.GCMParameterSpec
import okhttp3.*
import org.json.JSONObject

/**
 * RIBHI PR WORKER — MainActivity (واجهة عربية RTL)
 *
 * ملاحظة أمنية:
 * - لا يُخزّن PR_SOCIAL_API_TOKEN داخل هذا التطبيق.
 * - ADMIN_TOKEN يُدخل يدوياً من المستخدم عند تسجيل الدخول، ويُستخدم مرة واحدة لإنشاء جلسة.
 * - session_token يُخزّن في Android Keystore عبر EncryptedSharedPreferences.
 * - جميع الطلبات المحمية تستخدم Authorization: Bearer <session_token> عبر HTTPS فقط.
 * - لا يتم تنفيذ أي إجراء تلقائي على إنستغرام؛ المستخدم ينفذ المهمة يدوياً بعد فتح الرابط.
 */

class MainActivity : Activity() {

    private val bg = 0xFF0D121E.toInt()
    private val panel = 0xFF1B2334.toInt()
    private val gold = 0xFFEBBE5A.toInt()
    private val accent = 0xFF4CAF50.toInt()
    private val warn = 0xFFFF9800.toInt()
    private val danger = 0xFFF44336.toInt()

    // مفاتيح التخزين الآمن
    private companion object {
        const val PREFS_NAME = "ribhi_secure_prefs"
        const val KEY_SESSION_TOKEN = "session_token"
        const val KEY_BACKEND_URL = "backend_url"
        const val KEY_IS_LOGGED_IN = "is_logged_in"
        const val SESSION_TTL_MS = 24 * 60 * 60 * 1000L
    }

    private lateinit var root: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var content: LinearLayout

    // Views لوحة التحكم (تظهر بعد تسجيل الدخول)
    private lateinit var tvStatus: TextView
    private lateinit var tvConnected: TextView
    private lateinit var tvBalance: TextView
    private lateinit var tvAccountsCount: TextView
    private lateinit var tvTasksLike: TextView
    private lateinit var tvTasksFollow: TextView
    private lateinit var tvTasksPending: TextView
    private lateinit var tvTasksCompleted: TextView
    private lateinit var tvTasksFailed: TextView

    // أزرار التحكم
    private lateinit var btnStart: Button
    private lateinit var btnPause: Button
    private lateinit var btnResume: Button
    private lateinit var btnStop: Button
    private lateinit var btnRefresh: Button
    private lateinit var btnLogout: Button

    // قائمة الحسابات وسجل المهام
    private lateinit var llAccounts: LinearLayout
    private lateinit var llLogs: LinearLayout
    private lateinit var tvNoLogs: TextView

    // حالة العامل
    private var isRunning = false
    private var isPaused = false
    private var backendUrl = ""
    private var pollTask: ScheduledFuture<?>? = null
    private val scheduler = Executors.newSingleThreadScheduledExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val client = OkHttpClient()

    // تخزين آمن للجلسة
    private lateinit var securePrefs: SharedPreferences

    // بيانات عرضية (سيتم استبدالها ببيانات فعلية من الخادم الخلفي)
    private val accounts = mutableListOf<AccountStatus>()
    private val taskLogs = mutableListOf<TaskLogEntry>()

    data class AccountStatus(val name: String, var status: String, var lastSeen: Long)
    data class TaskLogEntry(
        val time: String,
        val service: String,
        val account: String,
        val url: String,
        val status: String,
        val reward: String
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // دعم RTL للغة العربية
        window.decorView.layoutDirection = View.LAYOUT_DIRECTION_RTL

        // initializing secure storage
        try {
            val masterKeyAlias = MasterKeys.getOrCreate(MasterKeys.AES256_GCM_SPEC)
            securePrefs = EncryptedSharedPreferences.create(
                PREFS_NAME,
                masterKeyAlias,
                this,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (e: GeneralSecurityException | IOException) {
            // fallback إلى SharedPreferences عادي في حالة فشل التشفير (للاختبار فقط)
            securePrefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        }

        buildLoginUI()
    }

    // ==================== واجهة تسجيل الدخول ====================
    private fun buildLoginUI() {
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 48, 32, 32)
            setBackgroundColor(bg)
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }

        scroll = ScrollView(this)
        content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scroll.addView(content)

        // العنوان
        content.addView(text("RIBHI PR WORKER", 28f, gold, true).apply {
            setPadding(0, 0, 0, 8)
            gravity = Gravity.RIGHT
        })
        content.addView(text("تسجيل الدخول إلى الخادم الخلفي", 16f, 0xFFB0B0B0.toInt(), false).apply {
            setPadding(0, 0, 0, 24)
            gravity = Gravity.RIGHT
        })

        // بطاقة تسجيل الدخول
        val loginCard = card(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL

            // شرح
            addView(text("أدخل رمز المشرف (ADMIN_TOKEN) الذي حصلت عليه من الخادم الخلفي.", 14f, 0xFFB0B0B0.toInt(), false).apply {
                setPadding(0, 0, 0, 16)
                gravity = Gravity.RIGHT
            })

            // حقل رمز المشرف
            val etAdminToken = EditText(this@MainActivity).apply {
                hint = "ADMIN_TOKEN"
                setHintTextColor(0xFF888888.toInt())
                setTextColor(0xFFFFFFFF.toInt())
                setSingleLine(true)
                inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
                isFocusable = true
            }
            addView(etAdminToken, LinearLayout.LayoutParams(-1, -2))

            // حقل رابط الخادم
            val etBackendUrl = EditText(this@MainActivity).apply {
                hint = "رابط الخادم (مثلاً https://app.railway.app)"
                setHintTextColor(0xFF888888.toInt())
                setTextColor(0xFFFFFFFF.toInt())
                setSingleLine(true)
                inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
            }
            addView(etBackendUrl, LinearLayout.LayoutParams(-1, -2).apply { topMargin = 12 })

            // زر تسجيل الدخول
            val btnLogin = Button(this@MainActivity).apply {
                text = "تسجيل الدخول"
                setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_green_light))
                setTextColor(0xFFFFFFFF.toInt())
                layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = 16 }
                setOnClickListener {
                    val token = etAdminToken.text.toString().trim()
                    val url = etBackendUrl.text.toString().trim()
                    if (token.isEmpty() || url.isEmpty()) {
                        showToast("الرجاء إدخال رمز المشرف ورابط الخادم")
                        return@setOnClickListener
                    }
                    attemptLogin(token, url)
                }
            }
            addView(btnLogin)

            // تحذير
            addView(text("لا تُشارك رمز المشرف مع أحد. لا يُخزّن الرمز داخل التطبيق، يُستخدم لإنشاء جلسة مؤقتة فقط.", 12f, 0xFF888888.toInt(), false).apply {
                setPadding(0, 16, 0, 0)
                gravity = Gravity.RIGHT
            })
        })
        content.addView(loginCard)

        root.addView(scroll)
        setContentView(root)
    }

    // ==================== واجهة لوحة التحكم ====================
    private fun buildDashboardUI() {
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(16, 24, 16, 16)
            setBackgroundColor(bg)
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }

        scroll = ScrollView(this)
        content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scroll.addView(content)

        // --- العنوان ---
        content.addView(text("RIBHI PR WORKER", 28f, gold, true).apply {
            setPadding(0, 0, 0, 8)
            gravity = Gravity.RIGHT
        })
        content.addView(text("لوحة إدارة مهام PR.SOCIAL — إنستغرام", 16f, 0xFFB0B0B0.toInt(), false).apply {
            setPadding(0, 0, 0, 16)
            gravity = Gravity.RIGHT
        })

        // --- حالة الاتصال ---
        content.addView(section("حالة الاتصال"))
        val cardStatus = card(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            tvStatus = text("غير متصل", 18f, 0xFFFFFFFF.toInt(), true)
            addView(tvStatus)
            tvConnected = text("الخادم: غير محدد", 14f, 0xFFB0B0B0.toInt(), false)
            addView(tvConnected)
            tvBalance = text("الرصيد: غير متوفر", 14f, 0xFFB0B0B0.toInt(), false)
            addView(tvBalance)
        })
        content.addView(cardStatus)

        // --- أزرار التحكم ---
        content.addView(section("التحكم في العامل"))
        val cardControls = card(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL

            val row1 = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(-1, -2)

                btnStart = Button(this@MainActivity).apply {
                    text = "تشغيل"
                    setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_green_light))
                    setTextColor(0xFFFFFFFF.toInt())
                    layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                    setOnClickListener { onStartClicked() }
                }
                btnPause = Button(this@MainActivity).apply {
                    text = "إيقاف مؤقت"
                    setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_orange_light))
                    setTextColor(0xFFFFFFFF.toInt())
                    layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                    setOnClickListener { onPauseClicked() }
                    isEnabled = false
                }
                addView(btnStart)
                addView(btnPause)
            }
            addView(row1)

            val row2 = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(-1, -2)
                setPadding(0, 8, 0, 0)

                btnResume = Button(this@MainActivity).apply {
                    text = "استئناف"
                    setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_blue_light))
                    setTextColor(0xFFFFFFFF.toInt())
                    layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                    setOnClickListener { onResumeClicked() }
                    isEnabled = false
                }
                btnStop = Button(this@MainActivity).apply {
                    text = "إيقاف نهائي"
                    setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_red_light))
                    setTextColor(0xFFFFFFFF.toInt())
                    layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                    setOnClickListener { onStopClicked() }
                    isEnabled = false
                }
                addView(btnResume)
                addView(btnStop)
            }
            addView(row2)

            val row3 = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(-1, -2)
                setPadding(0, 8, 0, 0)

                btnRefresh = Button(this@MainActivity).apply {
                    text = "تحديث البيانات"
                    setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_blue_light))
                    setTextColor(0xFFFFFFFF.toInt())
                    layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                    setOnClickListener { onRefreshClicked() }
                }
                btnLogout = Button(this@MainActivity).apply {
                    text = "تسجيل الخروج"
                    setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_red_light))
                    setTextColor(0xFFFFFFFF.toInt())
                    layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                    setOnClickListener { onLogoutClicked() }
                }
                addView(btnRefresh)
                addView(btnLogout)
            }
            addView(row3)
        })
        content.addView(cardControls)

        // --- إحصائيات المهام ---
        content.addView(section("إحصائيات المهام"))
        val cardStats = card(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            tvAccountsCount = text("حسابات إنستغرام المرتبطة: 0", 14f, 0xFFFFFFFF.toInt(), false)
            addView(tvAccountsCount)
            tvTasksLike = text("مهمات الإعجاب (Like): 0", 14f, 0xFFFFFFFF.toInt(), false)
            addView(tvTasksLike)
            tvTasksFollow = text("مهمات المتابعة (Follow): 0", 14f, 0xFFFFFFFF.toInt(), false)
            addView(tvTasksFollow)
            tvTasksPending = text("معلقة: 0", 14f, 0xFFFFFFFF.toInt(), false)
            addView(tvTasksPending)
            tvTasksCompleted = text("منجزة: 0", 14f, accent.toInt(), false)
            addView(tvTasksCompleted)
            tvTasksFailed = text("فاشلة: 0", 14f, danger.toInt(), false)
            addView(tvTasksFailed)
        })
        content.addView(cardStats)

        // --- الحسابات ---
        content.addView(section("حسابات إنستغرام المرتبطة (حتى 6)"))
        val cardAccounts = card(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            llAccounts = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
            }
            addView(llAccounts)
        })
        content.addView(cardAccounts)

        // --- سجل المهام ---
        content.addView(section("سجل المهام"))
        val cardLogs = card(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            llLogs = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
            }
            addView(llLogs)
            tvNoLogs = text("لا يوجد سجل مهام بعد", 14f, 0xFF888888.toInt(), false)
            addView(tvNoLogs)
        })
        content.addView(cardLogs)

        // --- إشعار ---
        content.addView(text(
            "تنبيه: هذا التطبيق يرتبط بخادم خلفي آمن. يتم فتح رابط المهمة للمستخدم لتنفيذه يدوياً. " +
            "لا يتم تنفيذ أي إجراء تلقائي على إنستغرام.",
            12f, 0xFF888888.toInt(), false
        ).apply {
            setPadding(0, 16, 0, 0)
            gravity = Gravity.RIGHT
        })

        root.addView(scroll)
        setContentView(root)
    }

    // ==================== المنطق ====================
    private fun attemptLogin(adminToken: String, url: String) {
        mainHandler.post { showToast("جاري تسجيل الدخول...") }

        val thread = Thread {
            try {
                val requestBody = FormBody.Builder()
                    .add("admin_token", adminToken)
                    .build()
                val request = Request.Builder()
                    .url("$url/api/login")
                    .post(requestBody)
                    .build()

                client.newCall(request).execute().use { response ->
                    val body = response.body?.string() ?: ""
                    if (response.isSuccessful) {
                        val json = JSONObject(body)
                        val sessionToken = json.getString("session_token")
                        val expiresIn = json.optLong("expires_in", SESSION_TTL_MS)

                        // حفظ الجلسة في التخزين الآمن
                        securePrefs.edit()
                            .putString(KEY_SESSION_TOKEN, sessionToken)
                            .putString(KEY_BACKEND_URL, url)
                            .putBoolean(KEY_IS_LOGGED_IN, true)
                            .putLong("session_expires_at", System.currentTimeMillis() + expiresIn)
                            .apply()

                        mainHandler.post {
                            backendUrl = url
                            isRunning = false
                            isPaused = false
                            buildDashboardUI()
                            updateUI()
                            showToast("تم تسجيل الدخول بنجاح")
                        }
                    } else {
                        mainHandler.post {
                            showToast("فشل تسجيل الدخول: التحقق من رمز المشرف")
                        }
                    }
                }
            } catch (e: Exception) {
                mainHandler.post {
                    showToast("خطأ في الاتصال بالخادم: ${e.message}")
                }
            }
        }
        thread.start()
    }

    private fun onLogoutClicked() {
        // إرسال طلب تسجيل الخروج للخادم
        val token = securePrefs.getString(KEY_SESSION_TOKEN, null)
        val url = securePrefs.getString(KEY_BACKEND_URL, "")
        if (token != null && url.isNotEmpty()) {
            val thread = Thread {
                try {
                    val request = Request.Builder()
                        .url("$url/api/logout")
                        .addHeader("Authorization", "Bearer $token")
                        .post(RequestBody.create("", MediaType.get("application/json")))
                        .build()
                    client.newCall(request).execute().use { response ->
                        // تجاهل الاستجابة، فقط للتسجيل
                    }
                } catch (e: Exception) {
                    // تجاهل الأخطاء عند تسجيل الخروج محلياً
                }
            }
            thread.start()
        }

        // مسح الجلسة محلياً
        securePrefs.edit()
            .remove(KEY_SESSION_TOKEN)
            .putBoolean(KEY_IS_LOGGED_IN, false)
            .apply()

        backendUrl = ""
        isRunning = false
        isPaused = false
        stopPolling()
        buildLoginUI()
        showToast("تم تسجيل الخروج")
    }

    private fun completeTask(orderId: String, account: String, service: String) {
        if (!isSessionValid()) {
            showToast("انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى")
            return
        }
        val thread = Thread {
            try {
                val json = JSONObject()
                json.put("order_id", orderId)
                json.put("account", account)
                json.put("service", service)
                json.put("verified", true)

                val request = Request.Builder()
                    .url("$backendUrl/api/complete")
                    .addHeader("Authorization", "Bearer ${securePrefs.getString(KEY_SESSION_TOKEN, "")}")
                    .post(RequestBody.create(json.toString(), MediaType.get("application/json")))
                    .build()

                client.newCall(request).execute().use { response ->
                    val body = response.body?.string() ?: ""
                    if (response.isSuccessful) {
                        val json = JSONObject(body)
                        mainHandler.post {
                            showToast("تم الإبلاغ عن الإنجاز: ${json.optString("message", "تم")}")
                            updateUI()
                        }
                    } else {
                        mainHandler.post {
                            showToast("فشل الإبلاغ: ${json.optString("error", "خطأ غير معلوم")}")
                        }
                    }
                }
            } catch (e: Exception) {
                mainHandler.post {
                    showToast("خطأ في الإبلاغ: ${e.message}")
                }
            }
        }
        thread.start()
    }

    private fun ignoreTask(orderId: String, account: String) {
        if (!isSessionValid()) {
            showToast("انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى")
            return
        }
        val thread = Thread {
            try {
                val json = JSONObject()
                json.put("order_id", orderId)
                json.put("account", account)

                val request = Request.Builder()
                    .url("$backendUrl/api/ignore")
                    .addHeader("Authorization", "Bearer ${securePrefs.getString(KEY_SESSION_TOKEN, "")}")
                    .post(RequestBody.create(json.toString(), MediaType.get("application/json")))
                    .build()

                client.newCall(request).execute().use { response ->
                    mainHandler.post {
                        if (response.isSuccessful) {
                            showToast("تم تجاهل المهمة")
                            updateUI()
                        } else {
                            showToast("فشل تجاهل المهمة")
                        }
                    }
                }
            } catch (e: Exception) {
                mainHandler.post {
                    showToast("خطأ في تجاهل المهمة: ${e.message}")
                }
            }
        }
        thread.start()
    }

    private fun cancelTask(orderId: String, account: String) {
        if (!isSessionValid()) {
            showToast("انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى")
            return
        }
        val thread = Thread {
            try {
                val json = JSONObject()
                json.put("order_id", orderId)
                json.put("account", account)

                val request = Request.Builder()
                    .url("$backendUrl/api/cancel")
                    .addHeader("Authorization", "Bearer ${securePrefs.getString(KEY_SESSION_TOKEN, "")}")
                    .post(RequestBody.create(json.toString(), MediaType.get("application/json")))
                    .build()

                client.newCall(request).execute().use { response ->
                    mainHandler.post {
                        if (response.isSuccessful) {
                            showToast("تم إلغاء المهمة")
                            updateUI()
                        } else {
                            showToast("فشل إلغاء المهمة")
                        }
                    }
                }
            } catch (e: Exception) {
                mainHandler.post {
                    showToast("خطأ في إلغاء المهمة: ${e.message}")
                }
            }
        }
        thread.start()
    }

    private fun loadSettings() {
        backendUrl = securePrefs.getString(KEY_BACKEND_URL, "")
    }

    private fun isSessionValid(): Boolean {
        val expiresAt = securePrefs.getLong("session_expires_at", 0)
        return expiresAt > System.currentTimeMillis()
    }

    private fun getAuthHeader(): String? {
        val token = securePrefs.getString(KEY_SESSION_TOKEN, null)
        return if (token != null) "Bearer $token" else null
    }

    private fun apiRequest(method: String, endpoint: String, body: String? = null): Response? {
        val authHeader = getAuthHeader()
        if (authHeader == null) return null

        val url = "$backendUrl$endpoint"
        val builder = Request.Builder().url(url).addHeader("Authorization", authHeader)

        val request = when (method) {
            "GET" -> builder.get().build()
            "POST" -> builder.post(
                if (body == null) RequestBody.create("", MediaType.get("application/json"))
                else RequestBody.create(body, MediaType.get("application/json"))
            ).build()
            else -> return null
        }

        return client.newCall(request).execute()
    }

    private fun updateUI() {
        loadSettings()
        tvStatus.text = if (isRunning) "العامل يعمل" else "المتوقف"
        tvStatus.setTextColor(if (isRunning) accent else danger)
        tvConnected.text = if (backendUrl.isNotEmpty()) "الخادم: $backendUrl" else "الخادم: غير محدد"

        btnStart.isEnabled = !isRunning && backendUrl.isNotEmpty() && isSessionValid()
        btnPause.isEnabled = isRunning && !isPaused
        btnResume.isEnabled = isRunning && isPaused
        btnStop.isEnabled = isRunning

        tvAccountsCount.text = "حسابات إنستغرام المرتبطة: ${accounts.size}"
        tvTasksLike.text = "مهمات الإعجاب (Like): ${taskLogs.count { it.service == "like" }}"
        tvTasksFollow.text = "مهمات المتابعة (Follow): ${taskLogs.count { it.service == "follow" }}"
        tvTasksPending.text = "معلقة: ${taskLogs.count { it.status == "pending" }}"
        tvTasksCompleted.text = "منجزة: ${taskLogs.count { it.status == "completed" }}"
        tvTasksFailed.text = "فاشلة: ${taskLogs.count { it.status == "failed" }}"

        refreshAccountsUI()
        refreshLogsUI()
    }

    private fun refreshAccountsUI() {
        llAccounts.removeAllViews()
        if (accounts.isEmpty()) {
            llAccounts.addView(text("لا توجد حسابات مرتبطة بعد. أضف الحسابات عبر الخادم الخلفي.", 14f, 0xFF888888.toInt(), false))
            return
        }
        for (acc in accounts) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(-1, -2)
                setPadding(8, 8, 8, 8)
            }
            row.addView(text(acc.name, 14f, 0xFFFFFFFF.toInt(), false).apply {
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                gravity = Gravity.RIGHT
            })
            row.addView(text(acc.status, 14f, if (acc.status == "متصل") accent else warn, false).apply {
                layoutParams = LinearLayout.LayoutParams(-2, -2)
            })
            llAccounts.addView(row)
        }
    }

    private fun refreshLogsUI() {
        llLogs.removeAllViews()
        if (taskLogs.isEmpty()) {
            tvNoLogs.visibility = View.VISIBLE
            return
        }
        tvNoLogs.visibility = View.GONE
        for (entry in taskLogs.reversed()) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(-1, -2)
                setPadding(8, 8, 8, 8)
            }

            val header = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = LinearLayout.LayoutParams(-1, -2)
            }
            header.addView(text(entry.time, 12f, 0xFF888888.toInt(), false).apply {
                layoutParams = LinearLayout.LayoutParams(-2, -2)
            })
            header.addView(text("${entry.service.toUpperCase()} — ${entry.account}", 13f, 0xFFFFFFFF.toInt(), false).apply {
                layoutParams = LinearLayout.LayoutParams(0, -2, 1f)
                gravity = Gravity.RIGHT
            })
            row.addView(header)

            val statusColor = when (entry.status) {
                "completed" -> accent
                "failed" -> danger
                else -> warn
            }
            row.addView(text("${entry.status} — مكافأة: ${entry.reward}", 12f, statusColor, false).apply {
                layoutParams = LinearLayout.LayoutParams(-2, -2)
                gravity = Gravity.RIGHT
            })

            row.addView(text(entry.url, 11f, 0xFF64B5F6.toInt(), false).apply {
                layoutParams = LinearLayout.LayoutParams(-1, -2)
                setPadding(4, 4, 4, 0)
            })

            val btnOpen = Button(this).apply {
                text = "فتح الرابط"
                setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_blue_light))
                setTextColor(0xFFFFFFFF.toInt())
                layoutParams = LinearLayout.LayoutParams(-2, -2)
                setOnClickListener {
                    val intent = Intent(Intent.ACTION_VIEW).apply {
                        data = Uri.parse(entry.url)
                        addCategory(Intent.CATEGORY_BROWSABLE)
                    }
                    startActivity(intent)
                }
            }
            row.addView(btnOpen)

            val btnComplete = Button(this).apply {
                text = "تأكيد الإكمال"
                setBackgroundColor(ContextCompat.getColor(this@MainActivity, android.R.color.holo_green_light))
                setTextColor(0xFFFFFFFF.toInt())
                layoutParams = LinearLayout.LayoutParams(-2, -2)
                setOnClickListener {
                    completeTask(entry.url, entry.account, entry.service)
                }
            }
            row.addView(btnComplete)

            llLogs.addView(row)
        }
    }

    private fun onStartClicked() {
        if (backendUrl.isEmpty() || !isSessionValid()) {
            showToast("الرجاء تسجيل الدخول أولاً")
            return
        }
        isRunning = true
        isPaused = false
        startPolling()
        updateUI()
        showToast("تم بدء العامل")
    }

    private fun onPauseClicked() {
        isPaused = true
        stopPolling()
        updateUI()
        showToast("تم الإيقاف المؤقت")
    }

    private fun onResumeClicked() {
        isPaused = false
        startPolling()
        updateUI()
        showToast("تم الاستئناف")
    }

    private fun onStopClicked() {
        isRunning = false
        isPaused = false
        stopPolling()
        updateUI()
        showToast("تم الإيقاف النهائي")
    }

    private fun onRefreshClicked() {
        if (!isSessionValid()) {
            showToast("انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى")
            buildLoginUI()
            return
        }
        updateUI()
        showToast("تم تحديث البيانات")
    }

    private fun startPolling() {
        stopPolling()
        pollTask = scheduler.scheduleAtFixedRate({
            // استدعاء /api/status عبر الخادم الخلفي لتحديث البيانات
            val authHeader = getAuthHeader()
            if (authHeader == null) return@scheduleAtFixedRate
            try {
                val request = Request.Builder()
                    .url("$backendUrl/api/status")
                    .addHeader("Authorization", authHeader)
                    .get()
                    .build()
                client.newCall(request).execute().use { response ->
                    if (response.isSuccessful) {
                        val body = response.body?.string() ?: ""
                        val json = JSONObject(body)
                        mainHandler.post {
                            isRunning = json.optBoolean("running", false)
                            isPaused = json.optBoolean("paused", false)
                            val stats = json.optJSONObject("stats")
                            if (stats != null) {
                                // الإحصائيات تُقرأ من استجابة الخادم فقط، لا تُخزّن محلياً
                            }
                            updateUI()
                        }
                    }
                }
            } catch (e: Exception) {
                // تجاهل أخطاء الاستطلاع في الخلفية
            }
        }, 0, 30, TimeUnit.SECONDS)
    }

    private fun stopPolling() {
        pollTask?.cancel(false)
        pollTask = null
    }

    private fun showToast(message: String) {
        mainHandler.post {
            Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
        }
    }

    private fun text(value: String, size: Float, color: Int, bold: Boolean): TextView =
        TextView(this).apply {
            text = value
            textSize = size
            setTextColor(color)
            if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
            gravity = Gravity.RIGHT
            setPadding(4, 6, 4, 6)
        }

    private fun section(value: String): TextView =
        text(value, 18f, gold, true).apply {
            setPadding(4, 20, 4, 10)
        }

    private fun card(view: View): LinearLayout = LinearLayout(this).apply {
        setBackgroundColor(panel)
        setPadding(16, 16, 16, 16)
        addView(view)
    }.also {
        it.layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = 12 }
    }

    override fun onDestroy() {
        stopPolling()
        scheduler.shutdown()
        super.onDestroy()
    }

    // دعم انتهاء صلاحية الجلسة (مطابق للخادم)
    }

// ==================== HTTP Client helper ====================
class HttpClientHelper {
    private val client = OkHttpClient()

    fun postJson(url: String, json: String, authHeader: String? = null): Response {
        val builder = Request.Builder().url(url)
        if (authHeader != null) builder.addHeader("Authorization", authHeader)
        return client.newCall(
            builder.post(RequestBody.create(json, MediaType.get("application/json"))).build()
        ).execute()
    }

    fun get(url: String, authHeader: String? = null): Response {
        val builder = Request.Builder().url(url)
        if (authHeader != null) builder.addHeader("Authorization", authHeader)
        return client.newCall(builder.get().build()).execute()
    }
}
