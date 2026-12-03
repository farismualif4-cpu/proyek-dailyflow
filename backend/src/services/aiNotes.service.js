const prisma = require("../config/prisma");
const openaiService = require("./openai.service");
const {
    aiNotesResponseSchema,
    actionPointItemSchema,
} = require("../validators/aiNotes.validator");

/**
 * Service untuk AI Notes Assistant
 * Menyediakan:
 * 1. AI Smart Summary (merangkum isi catatan).
 * 2. Auto Categorization (menyarankan kategori catatan).
 * 3. Action Point Extraction (mengekstrak butir tindakan menjadi AiActionProposal CREATE_TASK berstatus PENDING).
 */
class AiNotesService {
    /**
     * Mem-parse dan memvalidasi output JSON mentah dari OpenAI/Model.
     * Tidak ada fallback dummy proposal jika parsing gagal.
     * 
     * @param {string} rawResponseText
     * @returns {{ summary: string, suggestedCategory: string, categoryReason: string, validActionPoints: Array }}
     */
    parseAndValidateAiResponse(rawResponseText) {
        if (!rawResponseText || typeof rawResponseText !== "string" || rawResponseText.trim() === "") {
            const err = new Error("Respons dari model AI kosong atau tidak valid.");
            err.status = 502;
            throw err;
        }

        // 1. Bersihkan markdown code fence jika ada
        const cleaned = rawResponseText
            .replace(/^```json\s*/i, "")
            .replace(/^```\s*/i, "")
            .replace(/\s*```$/, "")
            .trim();

        // 2. Parse JSON. JANGAN membuat dummy fallback jika gagal parse!
        let parsedJson;
        try {
            parsedJson = JSON.parse(cleaned);
        } catch (parseErr) {
            const err = new Error(
                `Format respons AI tidak valid (bukan JSON yang valid). Respons AI tidak dapat diproses: ${parseErr.message}`
            );
            err.status = 502;
            throw err;
        }

        // 3. Validasi struktur respon AI Notes
        const validation = aiNotesResponseSchema.safeParse(parsedJson);
        if (!validation.success) {
            const issues = validation.error.issues
                .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                .join("; ");
            const err = new Error(
                `Struktur respons AI tidak memenuhi spesifikasi Notes Assistant DailyFlow: ${issues}`
            );
            err.status = 502;
            throw err;
        }

        const { summary, suggestedCategory, categoryReason, actionPoints = [] } = validation.data;

        // 4. Filter action points yang valid
        const validActionPoints = [];
        for (let i = 0; i < actionPoints.length; i++) {
            const ap = actionPoints[i];
            const apValidation = actionPointItemSchema.safeParse(ap);
            if (apValidation.success) {
                validActionPoints.push(apValidation.data);
            } else {
                console.warn(
                    `[AI Notes Validator] Action point #${i + 1} diabaikan karena tidak valid:`,
                    apValidation.error.issues.map((iss) => iss.message).join(", ")
                );
            }
        }

        return {
            summary,
            suggestedCategory,
            categoryReason: categoryReason || null,
            validActionPoints,
        };
    }

    /**
     * Menganalisis catatan pengguna: menghasilkan rangkuman, rekomendasi kategori,
     * dan usulan tindakan (CREATE_TASK) berstatus PENDING.
     * 
     * @param {Object} params
     * @param {string} params.userId
     * @param {string} [params.noteId]
     * @param {string} [params.title]
     * @param {string} [params.content]
     * @param {string} [params.mode='ALL']
     * @returns {Promise<{ summary: string, suggestedCategory: string, categoryReason: string, actionPoints: Array, proposals: Array, noteId: string|null }>}
     */
    async assistNotes({ userId, noteId = null, title = null, content = null, mode = "ALL" }) {
        let targetTitle = title || "";
        let targetContent = content || "";
        let targetCategory = "";

        // 1. Jika noteId diberikan, ambil dari database dan pastikan isolasi kepemilikan userId
        if (noteId) {
            const note = await prisma.note.findFirst({
                where: { id: noteId, userId },
            });

            if (!note) {
                const err = new Error("Catatan tidak ditemukan atau bukan milik Anda.");
                err.status = 404;
                throw err;
            }

            targetTitle = note.title;
            targetContent = note.content || "";
            targetCategory = note.category || "";
        }

        if (!targetContent || targetContent.trim().length < 5) {
            const err = new Error("Isi catatan terlalu singkat untuk dianalisis (minimal 5 karakter).");
            err.status = 400;
            throw err;
        }

        // 2. Susun prompt untuk OpenAI
        const systemPrompt = `Anda adalah AI Notes Assistant untuk aplikasi produktivitas DailyFlow.
Tugas Anda adalah menganalisis catatan pengguna dan memberikan:
1. "summary": Rangkuman ringkas, padat, dan informatif mengenai poin-poin utama catatan.
2. "suggestedCategory": Rekomendasi 1 kategori terbaik (misal: "Kerja", "Belajar", "Ide", "Teknologi", "Pribadi", "Proyek", dll).
3. "categoryReason": Alasan singkat mengapa kategori tersebut sesuai.
4. "actionPoints": Ekstraksi butir-butir tindakan konkret (to-do items) dari isi catatan yang dapat dijadikan tugas terpisah. Jika tidak ada tindakan yang perlu diambil, berikan array kosong [].

PENTING:
- Jangan mengubah database secara langsung. Anda HANYA memberikan analisis dan mengusulkan tindakan.
- Format respon WAJIB berupa JSON valid dengan struktur:
{
  "summary": "Teks rangkuman...",
  "suggestedCategory": "Nama Kategori",
  "categoryReason": "Alasan pemilihan kategori...",
  "actionPoints": [
    {
      "title": "Judul tugas",
      "description": "Deskripsi singkat tugas",
      "priority": "LOW" | "MEDIUM" | "HIGH",
      "dueDate": "YYYY-MM-DDTHH:mm:ssZ" | null
    }
  ]
}`;

        const userMessage = `Judul Catatan: "${targetTitle || "Tanpa Judul"}"
Kategori Saat Ini: "${targetCategory || "Belum ada"}"
Mode Analisis: "${mode}"

Isi Catatan:
"""
${targetContent}
"""`;

        let rawResponseText = "";
        let isFallback = false;
        let fallbackReason = null;

        // Environment test mock vs Real OpenAI call:
        // ATURAN KETAT: Mock HANYA aktif jika process.env.NODE_ENV === "test" DAN TEST_USE_AI_MOCK === "true"
        if (
            process.env.NODE_ENV === "test" &&
            process.env.TEST_USE_AI_MOCK === "true"
        ) {
            rawResponseText = this.getMockNotesResponse(targetTitle, targetContent, mode);
        } else {
            const aiResult = await openaiService.generateResponse({
                systemPrompt,
                userMessage,
            });
            rawResponseText = aiResult.reply;
            isFallback = Boolean(aiResult.isFallback);
            fallbackReason = aiResult.fallbackReason || null;
        }

        // 3. Parse dan validasi respons AI secara ketat
        const { summary, suggestedCategory, categoryReason, validActionPoints } =
            this.parseAndValidateAiResponse(rawResponseText);

        // 4. Simpan usulan butir tindakan sebagai AiActionProposal berstatus PENDING
        // Catatan asli TIDAK DIUBAH (hanya user yang dapat menyetujui)
        const createdProposals = [];
        for (const ap of validActionPoints) {
            const record = await prisma.aiActionProposal.create({
                data: {
                    type: "CREATE_TASK",
                    status: "PENDING",
                    title: ap.title,
                    description: ap.description || `Diekstrak dari catatan: ${targetTitle || "Catatan"}`,
                    reason: `Butir tindakan hasil ekstraksi AI dari catatan "${targetTitle || "Catatan"}"`,
                    actionData: {
                        title: ap.title,
                        description: ap.description || null,
                        priority: ap.priority || "MEDIUM",
                        dueDate: ap.dueDate || null,
                    },
                    userId,
                },
            });
            createdProposals.push(record);
        }

        return {
            summary,
            suggestedCategory,
            categoryReason,
            actionPoints: validActionPoints,
            proposals: createdProposals,
            noteId: noteId || null,
            isFallback,
            fallbackReason,
        };
    }

    /**
     * Mock response khusus untuk environment test (NODE_ENV === 'test').
     */
    getMockNotesResponse(title, content) {
        if (content.includes("TEST_INVALID_JSON")) {
            return "BUKAN_JSON_VALID: { summary: unclosed string, ";
        }

        if (content.includes("TEST_INVALID_ACTION_DATA")) {
            return JSON.stringify({
                summary: "Rangkuman untuk pengujian actionData invalid.",
                suggestedCategory: "Pengujian",
                categoryReason: "Konten ditujukan untuk verifikasi penyaringan data.",
                actionPoints: [
                    {
                        title: "Tindakan Valid",
                        description: "Deskripsi tindakan valid",
                        priority: "HIGH",
                        dueDate: null,
                    },
                    {
                        title: "", // Judul kosong sengaja untuk menguji penolakan
                        description: "Tindakan tanpa judul tidak boleh disimpan",
                        priority: "LOW",
                    },
                ],
            });
        }

        // Default mock respons realistis
        return JSON.stringify({
            summary: `Catatan "${title || "Rapat Tim"}" membahas evaluasi sprint dan integrasi fitur AI DailyFlow. Poin utama berfokus pada penyelesaian modul backend, validasi skema Zod, dan pengujian end-to-end.`,
            suggestedCategory: "Kerja",
            categoryReason: "Catatan ini berfokus pada rencana teknis pengembangan perangkat lunak dan koordinasi tim.",
            actionPoints: [
                {
                    title: "Implementasikan pengujian unit untuk AI Notes Assistant",
                    description: `Tindak lanjut dari catatan "${title || "Catatan"}"`,
                    priority: "HIGH",
                    dueDate: null,
                },
                {
                    title: "Lakukan review integrasi UI halaman Notes",
                    description: "Memastikan komponen AI Notes Assistant tampil responsif dan mudah digunakan",
                    priority: "MEDIUM",
                    dueDate: null,
                },
            ],
        });
    }
}

module.exports = new AiNotesService();
