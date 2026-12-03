const OpenAI = require("openai");

/**
 * Menghapus potongan API key (jika ada) dari pesan error agar tidak pernah bocor ke log/client.
 */
const sanitizeErrorMessage = (msg = "") =>
    String(msg).replace(/sk-[a-zA-Z0-9_\-]{10,}/g, "sk-***REDACTED***");

/**
 * Service untuk berkomunikasi dengan OpenAI SDK & Responses API,
 * serta fallback cerdas lokal khusus environment development.
 */
class OpenAiService {
    constructor() {
        this.client = null;
        this.cachedKey = null;
        this.cachedBaseUrl = null;
    }

    /**
     * Cek apakah local dev fallback diizinkan.
     * STRICT RULE: Tidak pernah aktif di production maupun test!
     */
    isDevFallbackAllowed() {
        return (
            process.env.NODE_ENV !== "production" &&
            process.env.NODE_ENV !== "test" &&
            process.env.AI_DEV_FALLBACK === "true"
        );
    }

    /**
     * Inisialisasi client OpenAI secara lazy loading (mendukung hot-reload env key).
     */
    getClient() {
        const apiKey = process.env.OPENAI_API_KEY;
        const baseURL = process.env.OPENAI_BASE_URL || null;

        // Jika dalam environment test dan key tidak tersedia, biarkan mock handler bekerja
        if (
            process.env.NODE_ENV === "test" &&
            (!apiKey || process.env.TEST_USE_AI_MOCK === "true")
        ) {
            return null;
        }

        if (!apiKey || apiKey.trim() === "") {
            const err = new Error(
                "OPENAI_API_KEY belum dikonfigurasi pada server backend."
            );
            err.status = 502;
            err.code = "OPENAI_NOT_CONFIGURED";
            throw err;
        }

        if (!this.client || this.cachedKey !== apiKey || this.cachedBaseUrl !== baseURL) {
            this.client = new OpenAI({
                apiKey: apiKey.trim(),
                ...(baseURL ? { baseURL: baseURL.trim() } : {}),
            });
            this.cachedKey = apiKey;
            this.cachedBaseUrl = baseURL;
        }

        return this.client;
    }

    /**
     * Memetakan error dari OpenAI SDK menjadi HTTP error yang aman untuk client.
     * PENTING: Jangan pernah meneruskan HTTP 401 ke frontend agar Axios tidak me-logout user!
     */
    mapProviderError(error) {
        const rawStatus = error?.status || error?.response?.status || 500;
        const rawCode = error?.code || error?.error?.code || "";
        const safeMessage = sanitizeErrorMessage(error?.message || "");

        if (rawStatus === 401 || rawCode === "expired_secret_key" || rawCode === "invalid_api_key") {
            const mapped = new Error(
                rawCode === "expired_secret_key" || /expired/i.test(safeMessage)
                    ? "OPENAI_API_KEY di server sudah kedaluwarsa (expired). Silakan perbarui API key di backend/.env."
                    : "OPENAI_API_KEY tidak valid. Periksa kembali konfigurasi di backend/.env."
            );
            mapped.status = 502;
            mapped.code = rawCode === "expired_secret_key" ? "OPENAI_KEY_EXPIRED" : "OPENAI_KEY_INVALID";
            return mapped;
        }

        if (rawStatus === 429 || rawCode === "insufficient_quota") {
            const mapped = new Error(
                "Kredit/kuota API OpenAI telah habis atau sedang terkena rate limit. Periksa billing OpenAI Anda."
            );
            mapped.status = 502;
            mapped.code = "OPENAI_QUOTA_EXCEEDED";
            return mapped;
        }

        if (error?.code === "OPENAI_NOT_CONFIGURED") {
            return error;
        }

        const mapped = new Error(
            safeMessage || "Gagal menghubungi layanan AI eksternal. Coba lagi sesaat."
        );
        mapped.status = rawStatus >= 500 ? 502 : rawStatus === 403 ? 502 : 502;
        mapped.code = "OPENAI_UNAVAILABLE";
        return mapped;
    }

    /**
     * Memanggil model AI untuk menghasilkan respons teks atau structured response.
     *
     * @param {Object} options
     * @param {string} options.systemPrompt Instruksi sistem & konteks data user
     * @param {string} options.userMessage Pesan pengguna
     * @param {Array<{ role: string, content: string }>} [options.conversationHistory=[]] Riwayat pesan sebelumnya
     * @returns {Promise<{ reply: string, usage: { promptTokens: number, completionTokens: number, totalTokens: number }, isFallback?: boolean, fallbackReason?: string }>}
     */
    async generateResponse({ systemPrompt, userMessage, conversationHistory = [] }) {
        // ATURAN 7: Mock hanya aktif jika process.env.NODE_ENV === "test"
        if (
            process.env.NODE_ENV === "test" &&
            (!process.env.OPENAI_API_KEY || process.env.TEST_USE_AI_MOCK === "true")
        ) {
            return this.getMockResponse(userMessage);
        }

        let client;
        try {
            client = this.getClient();
        } catch (configError) {
            if (this.isDevFallbackAllowed()) {
                return this.getSmartLocalFallback({
                    systemPrompt,
                    userMessage,
                    reason: configError.code || "OPENAI_NOT_CONFIGURED",
                });
            }
            throw configError;
        }

        const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
        const useCustomBaseUrl = Boolean(
            process.env.OPENAI_BASE_URL && !process.env.OPENAI_BASE_URL.includes("api.openai.com")
        );

        const messages = [
            { role: "system", content: systemPrompt },
            ...conversationHistory.map((m) => ({
                role: m.role,
                content: m.content,
            })),
            { role: "user", content: userMessage },
        ];

        try {
            // Gunakan Responses API jika menggunakan endpoint resmi OpenAI
            if (!useCustomBaseUrl && client.responses && typeof client.responses.create === "function") {
                try {
                    const response = await client.responses.create({
                        model,
                        input: messages,
                    });

                    const reply =
                        response.output_text || response.output?.[0]?.content?.[0]?.text || "";
                    const usage = response.usage || {};

                    return {
                        reply: reply.trim(),
                        usage: {
                            promptTokens: usage.input_tokens || usage.prompt_tokens || 0,
                            completionTokens: usage.output_tokens || usage.completion_tokens || 0,
                            totalTokens: usage.total_tokens || 0,
                        },
                        isFallback: false,
                    };
                } catch (respErr) {
                    // Jika error 404/method unsupported pada model tertentu, fallback ke chat.completions;
                    // tapi jika 401/429 langsung lempar agar tidak dobel request gagal.
                    if (respErr?.status === 401 || respErr?.status === 429) {
                        throw respErr;
                    }
                }
            }

            // Chat Completions (standar & kompatibel dengan Groq/OpenRouter/Gemini/Ollama)
            const completion = await client.chat.completions.create({
                model,
                messages,
                temperature: 0.7,
                max_tokens: 1500,
            });

            const reply = completion.choices[0]?.message?.content || "";
            const usage = completion.usage || {};

            return {
                reply: reply.trim(),
                usage: {
                    promptTokens: usage.prompt_tokens || 0,
                    completionTokens: usage.completion_tokens || 0,
                    totalTokens: usage.total_tokens || 0,
                },
                isFallback: false,
            };
        } catch (error) {
            const mappedError = this.mapProviderError(error);
            console.error(
                `OpenAI API Execution Error [${mappedError.code}]:`,
                mappedError.message
            );

            // Di environment development lokal (bukan production/test), aktifkan Smart Local Assistant
            // jika diizinkan di .env agar workflow UI tetap berjalan mulus saat API key expired/tanpa kredit.
            if (this.isDevFallbackAllowed()) {
                return this.getSmartLocalFallback({
                    systemPrompt,
                    userMessage,
                    reason: mappedError.code,
                });
            }

            throw mappedError;
        }
    }

    /**
     * Ekstrak konteks data asli pengguna dari systemPrompt untuk menghasilkan
     * respons cerdas berbasis data DailyFlow aktual saat dalam mode Local Dev Fallback.
     */
    getSmartLocalFallback({ systemPrompt = "", userMessage = "", reason = "OPENAI_UNAVAILABLE" }) {
        // 1. Jika permintaan berasal dari AI Smart Task Planner
        if (systemPrompt.includes("AI Smart Task Planner")) {
            const goalMatch = userMessage.match(/Sasaran Perencanaan:\s*"([^"]+)"/i);
            const goal = goalMatch ? goalMatch[1] : userMessage;
            const taskIdMatch = systemPrompt.match(/- ID:\s*([^\n\r]+)/);
            const targetTaskId = taskIdMatch ? taskIdMatch[1].trim() : null;

            const replyJson = targetTaskId
                ? {
                      analysis: `Analisis lokal untuk memecah tugas (${targetTaskId}): Sasaran "${goal}" dapat diselesaikan lebih cepat dengan membagi pekerjaan menjadi 2 langkah terstruktur (Riset/Persiapan dan Eksekusi/Verifikasi).`,
                      scheduleRecommendation:
                          "Kerjakan subtugas 1 pada sesi fokus pagi (45–60 menit), lalu lanjutkan subtugas 2 setelah istirahat singkat.",
                      proposals: [
                          {
                              type: "BATCH_CREATE_TASKS",
                              title: `Pecah Tugas: ${goal.slice(0, 35)}`,
                              description: `Rencana terstruktur untuk sasaran "${goal}"`,
                              reason: "Membagi target menjadi subtugas kecil meningkatkan konsistensi penyelesaian",
                              actionData: {
                                  tasks: [
                                      {
                                          title: `[Tahap 1] Persiapan & Rencana: ${goal.slice(0, 30)}`,
                                          description: "Identifikasi kebutuhan, referensi, dan langkah kerja utama",
                                          priority: "HIGH",
                                          dueDate: null,
                                      },
                                      {
                                          title: `[Tahap 2] Eksekusi & Finalisasi: ${goal.slice(0, 30)}`,
                                          description: "Implementasi utama dan pengecekan hasil akhir",
                                          priority: "MEDIUM",
                                          dueDate: null,
                                      },
                                  ],
                              },
                          },
                      ],
                  }
                : {
                      analysis: `Berdasarkan konteks DailyFlow Anda dan sasaran "${goal}", disarankan menetapkan satu tugas inti berprioritas tinggi agar target utama segera bergerak hari ini.`,
                      scheduleRecommendation:
                          "Alokasikan blok waktu fokus 60–90 menit di pagi hari tanpa distraksi untuk menyelesaikan tugas prioritas utama.",
                      proposals: [
                          {
                              type: "CREATE_TASK",
                              title: `Fokus Utama: ${goal.slice(0, 40)}`,
                              description: `Tugas hasil analisis AI Smart Planner untuk mencapai: ${goal}`,
                              reason: "Menjadikan sasaran Anda sebagai agenda tugas terukur di DailyFlow",
                              actionData: {
                                  title: `Fokus Utama: ${goal.slice(0, 40)}`,
                                  description: `Langkah konkret untuk mencapai sasaran: ${goal}`,
                                  priority: "HIGH",
                                  dueDate: null,
                              },
                          },
                      ],
                  };

            return {
                reply: JSON.stringify(replyJson),
                usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                isFallback: true,
                fallbackReason: reason,
            };
        }

        // 2. Jika permintaan berasal dari AI Notes Assistant
        if (systemPrompt.includes("AI Notes Assistant")) {
            const titleMatch = userMessage.match(/Judul Catatan:\s*"([^"]*)"/i);
            const contentMatch = userMessage.match(/Isi Catatan:\s*"""([\s\S]*?)"""/i);
            const noteTitle = titleMatch ? titleMatch[1] : "Catatan";
            const noteContent = contentMatch ? contentMatch[1].trim() : userMessage;

            // Tentukan kategori otomatis berdasarkan kata kunci konten
            let suggestedCategory = "Umum";
            let categoryReason = "Dikategorikan secara umum berdasarkan isi catatan.";
            if (/rapat|meeting|sprint|proyek|project|klien|tim|deadline|kerja|api|backend|frontend/i.test(noteContent)) {
                suggestedCategory = "Kerja";
                categoryReason = "Konten membahas proyek, koordinasi tim, atau pekerjaan teknis.";
            } else if (/belajar|kursus|materi|tutorial|baca|buku|riset|docker|react|node/i.test(noteContent)) {
                suggestedCategory = "Belajar";
                categoryReason = "Konten memuat topik pembelajaran, referensi, atau materi studi.";
            } else if (/ide|gagasan|konsep|fitur|inovasi/i.test(noteContent)) {
                suggestedCategory = "Ide";
                categoryReason = "Catatan berfokus pada eksplorasi ide dan konsep baru.";
            } else if (/belanja|kesehatan|olahraga|keluarga|rumah|liburan/i.test(noteContent)) {
                suggestedCategory = "Pribadi";
                categoryReason = "Catatan berkaitan dengan aktivitas atau rencana pribadi.";
            }

            // Buat ringkasan cerdas dari kalimat pertama/poin utama
            const cleanSentences = noteContent
                .split(/[\n.!?]+/)
                .map((s) => s.trim())
                .filter((s) => s.length > 4);
            const summaryPreview = cleanSentences.slice(0, 3).join(". ");
            const summary = `**Ringkasan "${noteTitle}":** ${summaryPreview || noteContent.slice(0, 180)}.`;

            // Ekstrak butir tindakan potensial
            const actionSentences = cleanSentences.filter((s) =>
                /perlu|harus|buat|kerjakan|selesaikan|cek|review|kirim|siapkan|tambah|fix|update|todo/i.test(s)
            );
            const actionPoints =
                actionSentences.length > 0
                    ? actionSentences.slice(0, 3).map((s, idx) => ({
                          title: s.length > 70 ? `${s.slice(0, 67)}...` : s,
                          description: `Diekstrak dari catatan "${noteTitle}"`,
                          priority: idx === 0 ? "HIGH" : "MEDIUM",
                          dueDate: null,
                      }))
                    : [
                          {
                              title: `Tindak lanjuti catatan: ${noteTitle.slice(0, 45)}`,
                              description: `Review ulang poin penting dari "${noteTitle}"`,
                              priority: "MEDIUM",
                              dueDate: null,
                          },
                      ];

            return {
                reply: JSON.stringify({
                    summary,
                    suggestedCategory,
                    categoryReason,
                    actionPoints,
                }),
                usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
                isFallback: true,
                fallbackReason: reason,
            };
        }

        // 3. Permintaan Chat AI (baca data nyata pengguna dari systemPrompt context!)
        const parseLines = (sectionHeader) => {
            const regex = new RegExp(`\\[${sectionHeader}[^\\]]*\\]:\\n([\\s\\S]*?)(?=\\n\\[|=+$)`, "i");
            const m = systemPrompt.match(regex);
            if (!m) return [];
            return m[1]
                .split("\n")
                .map((l) => l.trim())
                .filter((l) => l.startsWith("- ") && !/Tidak ada|Belum ada/i.test(l));
        };

        const activeTasks = parseLines("TUGAS AKTIF");
        const habits = parseLines("KEBIASAAN");
        const notes = parseLines("CATATAN TERBARU");
        const reminders = parseLines("PENGINGAT MENDATANG");

        let replyParts = [];
        const q = userMessage.toLowerCase();

        if (/tugas|task|prioritas|jadwal|fokus|kerja/i.test(q)) {
            replyParts.push("### 📋 Analisis Tugas Aktif Anda");
            if (activeTasks.length === 0) {
                replyParts.push("Saat ini Anda **belum memiliki tugas aktif** (Pending / In Progress). Anda bisa menambahkan tugas baru atau menggunakan **AI Smart Planner** di halaman Tasks!");
            } else {
                const highTasks = activeTasks.filter((t) => t.includes("Prioritas: HIGH"));
                replyParts.push(`Anda memiliki **${activeTasks.length} tugas aktif** saat ini (${highTasks.length} prioritas tinggi):`);
                replyParts.push(activeTasks.slice(0, 5).map((t) => t.replace(/\[ID: [^\]]+\]\s*/g, "")).join("\n"));
                replyParts.push(
                    highTasks.length > 0
                        ? "\n**Rekomendasi:** Selesaikan tugas berprioritas **HIGH** terlebih dahulu dalam sesi fokus 45–60 menit pertama Anda."
                        : "\n**Rekomendasi:** Pilih 1 tugas utama untuk dikerjakan sekarang dan tandai statusnya menjadi *In Progress*."
                );
            }
        } else if (/kebiasaan|habit|streak|check-in|rutinitas/i.test(q)) {
            replyParts.push("### 🔥 Evaluasi Kebiasaan Harian");
            if (habits.length === 0) {
                replyParts.push("Anda belum mendaftarkan kebiasaan di DailyFlow. Tambahkan kebiasaan harian di menu **Habits** untuk mulai membangun streak!");
            } else {
                const unchecked = habits.filter((h) => h.includes("BELUM"));
                replyParts.push(`Total kebiasaan aktif: **${habits.length}** | Belum check-in hari ini: **${unchecked.length}**`);
                replyParts.push(habits.map((h) => h.replace(/\[ID: [^\]]+\]\s*/g, "")).join("\n"));
                if (unchecked.length > 0) {
                    replyParts.push("\n**Tips:** Segera selesaikan check-in kebiasaan yang masih berstatus **BELUM** agar streak Anda tidak terputus hari ini!");
                } else {
                    replyParts.push("\nLuar biasa! Seluruh kebiasaan hari ini sudah Anda selesaikan.");
                }
            }
        } else if (/catatan|note|rangkum|ringkas/i.test(q)) {
            replyParts.push("### 📝 Ringkasan Catatan Terbaru");
            if (notes.length === 0) {
                replyParts.push("Belum ada catatan tersimpan. Buka halaman **Notes** untuk mencatat ide atau notula penting.");
            } else {
                replyParts.push(`Berikut **${notes.length} catatan terbaru** Anda:`);
                replyParts.push(notes.join("\n"));
                replyParts.push("\n*Tip: Anda juga bisa menekan ikon ✨ pada kartu catatan di halaman Notes untuk merangkum dan mengekstrak tugas otomatis.*");
            }
        } else if (/pengingat|reminder|agenda|ingat/i.test(q)) {
            replyParts.push("### ⏰ Pengingat Mendatang");
            if (reminders.length === 0) {
                replyParts.push("Tidak ada pengingat mendatang yang terjadwal saat ini.");
            } else {
                replyParts.push(reminders.map((r) => r.replace(/\[ID: [^\]]+\]\s*/g, "")).join("\n"));
            }
        } else {
            replyParts.push("### ✨ Ringkasan Produktivitas DailyFlow Anda");
            replyParts.push(
                `- **Tugas Aktif:** ${activeTasks.length} item\n` +
                `- **Kebiasaan:** ${habits.length} item (${habits.filter((h) => h.includes("BELUM")).length} belum check-in hari ini)\n` +
                `- **Catatan Terbaru:** ${notes.length} item\n` +
                `- **Pengingat Mendatang:** ${reminders.length} item`
            );
            if (activeTasks.length > 0) {
                replyParts.push("\n**Tugas Teratas:**\n" + activeTasks.slice(0, 3).map((t) => t.replace(/\[ID: [^\]]+\]\s*/g, "")).join("\n"));
            }
            replyParts.push("\nTanyakan secara spesifik tentang *prioritas tugas*, *status kebiasaan*, *rangkuman catatan*, atau *pengingat mendatang*!");
        }

        const reasonNote =
            reason === "OPENAI_KEY_EXPIRED"
                ? "API key OpenAI kedaluwarsa"
                : reason === "OPENAI_QUOTA_EXCEEDED"
                  ? "kredit OpenAI habis"
                  : "API key OpenAI belum aktif";

        replyParts.push(`\n> *Mode Asisten Lokal Dev aktif (${reasonNote}). Perbarui \`OPENAI_API_KEY\` di \`backend/.env\` kapan saja untuk respons GPT langsung.*`);

        return {
            reply: replyParts.join("\n\n"),
            usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            isFallback: true,
            fallbackReason: reason,
        };
    }

    /**
     * Mock generator khusus untuk environment test (NODE_ENV === 'test').
     */
    getMockResponse(userMessage) {
        let reply =
            "Halo! Saya adalah asisten AI DailyFlow Anda. Saya siap membantu mengelola tugas, kebiasaan, catatan, dan pengingat Anda.";

        if (/tugas|task/i.test(userMessage)) {
            reply =
                "Berdasarkan data Anda, Anda memiliki beberapa tugas yang belum selesai. Fokuslah pada tugas dengan prioritas tinggi terlebih dahulu.";
        } else if (/kebiasaan|habit/i.test(userMessage)) {
            reply =
                "Saya mencatat kebiasaan harian Anda. Jangan lupa melakukan check-in hari ini agar streak Anda tetap terjaga!";
        } else if (/catatan|note/i.test(userMessage)) {
            reply =
                "Catatan terbaru Anda telah tersimpan dengan aman. Apakah Anda ingin saya merangkumnya?";
        }

        return {
            reply,
            usage: {
                promptTokens: 50,
                completionTokens: 35,
                totalTokens: 85,
            },
        };
    }
}

module.exports = new OpenAiService();
