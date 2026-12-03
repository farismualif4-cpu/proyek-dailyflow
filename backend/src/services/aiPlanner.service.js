const prisma = require("../config/prisma");
const { getUserContext } = require("./aiContext.service");
const openaiService = require("./openai.service");
const {
    aiPlannerResponseSchema,
    singleProposalSchema,
} = require("../validators/aiPlanner.validator");

/**
 * Service untuk AI Smart Task Planner
 * Menganalisis sasaran/tugas pengguna, memberikan rekomendasi jadwal,
 * dan menghasilkan usulan tindakan terstruktur (AiActionProposal) berstatus PENDING.
 */
class AiPlannerService {
    /**
     * Mem-parse dan memvalidasi output mentah dari OpenAI / Model.
     * JANGAN MEMBUAT FALLBACK DUMMY PROPOSAL jika parsing gagal.
     * 
     * @param {string} rawResponseText
     * @returns {{ analysis: string, scheduleRecommendation: string, validProposals: Array }}
     */
    parseAndValidateAiResponse(rawResponseText) {
        if (!rawResponseText || typeof rawResponseText !== "string" || rawResponseText.trim() === "") {
            const err = new Error("Respons dari model AI kosong atau tidak valid.");
            err.status = 502;
            throw err;
        }

        // 1. Bersihkan jika model membungkus dengan markdown code fence ```json ... ```
        const cleaned = rawResponseText
            .replace(/^```json\s*/i, "")
            .replace(/^```\s*/i, "")
            .replace(/\s*```$/, "")
            .trim();

        // 2. Parse JSON. JANGAN membuat fallback dummy proposal jika parsing gagal!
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

        // 3. Validasi struktur utama (analysis dan scheduleRecommendation)
        const structureValidation = aiPlannerResponseSchema.safeParse(parsedJson);
        if (!structureValidation.success) {
            const issueDetails = structureValidation.error.issues
                .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                .join("; ");
            const err = new Error(
                `Struktur respons AI tidak memenuhi spesifikasi DailyFlow: ${issueDetails}`
            );
            err.status = 502;
            throw err;
        }

        const { analysis, scheduleRecommendation, proposals = [] } = structureValidation.data;

        // 4. Validasi setiap proposal dan actionData-nya secara ketat.
        // Proposal invalid TIDAK BOLEH disimpan ke database.
        const validProposals = [];
        const rawProposalsList = Array.isArray(proposals) ? proposals : [];

        for (let i = 0; i < rawProposalsList.length; i++) {
            const prop = rawProposalsList[i];
            const proposalValidation = singleProposalSchema.safeParse(prop);

            if (proposalValidation.success) {
                validProposals.push(proposalValidation.data);
            } else {
                const issues = proposalValidation.error.issues
                    .map((iss) => `${iss.path.join(".")}: ${iss.message}`)
                    .join(", ");
                console.warn(
                    `[AI Planner Validator] Proposal #${i + 1} diabaikan karena actionData/struktur tidak valid: ${issues}`
                );
            }
        }

        return {
            analysis,
            scheduleRecommendation,
            validProposals,
        };
    }

    /**
     * Menghasilkan rencana tugas cerdas dan proposal tindakan.
     * 
     * @param {Object} params
     * @param {string} params.userId
     * @param {string} params.goal
     * @param {string} [params.taskId]
     * @param {string} [params.conversationId]
     * @returns {Promise<{ analysis: string, scheduleRecommendation: string, proposals: Array }>}
     */
    async planTasks({ userId, goal, taskId = null, conversationId = null }) {
        // 1. Ambil konteks produktivitas pengguna aktif (terisolasi per userId)
        const userContext = await getUserContext(userId);

        let targetTaskContext = "";
        if (taskId) {
            const task = await prisma.task.findFirst({
                where: { id: taskId, userId },
            });
            if (task) {
                targetTaskContext = `\nTugas spesifik yang ingin dianalisis/dipecah:
- ID: ${task.id}
- Judul: ${task.title}
- Deskripsi: ${task.description || "(kosong)"}
- Prioritas: ${task.priority}
- Status: ${task.status}
- Tenggat: ${task.dueDate ? task.dueDate.toISOString() : "Tidak ada"}
`;
            }
        }

        const systemPrompt = `Anda adalah AI Smart Task Planner untuk DailyFlow.
Tugas Anda adalah:
1. Menganalisis target/sasaran pengguna berdasarkan data tugas aktif, catatan, kebiasaan, dan pengingat yang ada.
2. Memberikan rekomendasi jadwal kerja dan prioritas yang realistis.
3. Mengusulkan 1 sampai 3 tindakan konkret (CREATE_TASK, UPDATE_TASK, BATCH_CREATE_TASKS, atau DELETE_TASK).

PENTING:
- Anda HANYA mengusulkan tindakan. Tindakan Anda TIDAK akan langsung mengubah database sampai disetujui pengguna.
- Berikan format respon HARUS berupa JSON valid dengan struktur:
{
  "analysis": "Penjelasan analisis prioritas...",
  "scheduleRecommendation": "Rekomendasi jadwal pengerjaan...",
  "proposals": [
    {
      "type": "CREATE_TASK" | "UPDATE_TASK" | "BATCH_CREATE_TASKS" | "DELETE_TASK",
      "title": "Judul singkat usulan",
      "description": "Deskripsi usulan",
      "reason": "Alasan tindakan ini disarankan",
      "actionData": { ...parameter sesuai tipe }
    }
  ]
}

Format actionData per tipe:
- CREATE_TASK: { "title": string, "description": string, "priority": "LOW"|"MEDIUM"|"HIGH", "dueDate": "YYYY-MM-DDTHH:mm:ssZ" | null }
- UPDATE_TASK: { "taskId": string, "title"?: string, "priority"?: "LOW"|"MEDIUM"|"HIGH", "status"?: "PENDING"|"IN_PROGRESS"|"COMPLETED", "dueDate"?: string }
- BATCH_CREATE_TASKS: { "tasks": [ { "title": string, "description": string, "priority": "LOW"|"MEDIUM"|"HIGH", "dueDate": string | null } ] }
- DELETE_TASK: { "taskId": string }

${userContext}
${targetTaskContext}`;

        const userMessage = `Sasaran Perencanaan: "${goal}"`;

        let rawResponseText = "";
        let isFallback = false;
        let fallbackReason = null;

        // Environment test mock vs Real OpenAI call:
        // ATURAN KETAT: Mock HANYA aktif jika process.env.NODE_ENV === "test" DAN TEST_USE_AI_MOCK === "true"
        if (
            process.env.NODE_ENV === "test" &&
            process.env.TEST_USE_AI_MOCK === "true"
        ) {
            rawResponseText = this.getMockPlannerResponse(goal, taskId);
        } else {
            const aiResult = await openaiService.generateResponse({
                systemPrompt,
                userMessage,
            });
            rawResponseText = aiResult.reply;
            isFallback = Boolean(aiResult.isFallback);
            fallbackReason = aiResult.fallbackReason || null;
        }

        // 2. Parse & Validasi respon AI secara ketat
        const { analysis, scheduleRecommendation, validProposals } =
            this.parseAndValidateAiResponse(rawResponseText);

        // 3. Simpan HANYA proposal yang valid ke database berstatus PENDING (TIDAK mengubah tabel Task)
        const createdProposals = [];
        for (const p of validProposals) {
            const record = await prisma.aiActionProposal.create({
                data: {
                    type: p.type,
                    status: "PENDING",
                    title: p.title,
                    description: p.description || null,
                    reason: p.reason || null,
                    actionData: p.actionData,
                    userId,
                    conversationId: conversationId || null,
                },
            });
            createdProposals.push(record);
        }

        return {
            analysis,
            scheduleRecommendation,
            proposals: createdProposals,
            isFallback,
            fallbackReason,
        };
    }

    /**
     * Mock response khusus untuk environment test (NODE_ENV === 'test').
     */
    getMockPlannerResponse(goal, taskId) {
        // Mock skenario pengujian respons JSON invalid
        if (goal === "TEST_INVALID_JSON") {
            return "INI_BUKAN_JSON_VALID: { analysis: missing_quote, proposals: [ ";
        }

        // Mock skenario pengujian actionData invalid:
        // Memberikan 1 proposal valid dan 1 proposal invalid (CREATE_TASK tanpa title)
        if (goal === "TEST_INVALID_ACTION_DATA") {
            return JSON.stringify({
                analysis: "Analisis pengujian filter actionData.",
                scheduleRecommendation: "Rekomendasi jadwal pengujian filter.",
                proposals: [
                    {
                        type: "CREATE_TASK",
                        title: "Proposal Valid",
                        description: "Deskripsi valid",
                        reason: "Alasan valid",
                        actionData: {
                            title: "Tugas Valid yang Sah",
                            priority: "HIGH",
                            dueDate: null,
                        },
                    },
                    {
                        type: "CREATE_TASK",
                        title: "Proposal Rusak Tanpa Title di ActionData",
                        description: "Proposal ini harus diabaikan dan TIDAK disimpan ke database",
                        reason: "Menguji pencegahan penyimpanan data invalid",
                        actionData: {
                            description: "Hanya ada deskripsi, judul sengaja dikosongkan",
                        },
                    },
                    {
                        type: "UPDATE_TASK",
                        title: "Proposal Rusak Tanpa taskId",
                        description: "UPDATE_TASK tanpa taskId",
                        reason: "Menguji penolakan UPDATE_TASK invalid",
                        actionData: {
                            title: "Judul Baru",
                        },
                    },
                ],
            });
        }

        if (taskId) {
            return JSON.stringify({
                analysis: `Analisis untuk memecah tugas ${taskId}: Proyek ini memerlukan beberapa tahap eksekusi bertahap.`,
                scheduleRecommendation: "Selesaikan subtugas 1 terlebih dahulu sebelum lanjut ke tahap pengujian.",
                proposals: [
                    {
                        type: "BATCH_CREATE_TASKS",
                        title: "Pecah Tugas Menjadi 2 Subtugas",
                        description: "Dua subtugas terarah untuk menyelesaikan target utama",
                        reason: "Memecah tugas besar mengurangi beban kognitif dan memudahkan eksekusi",
                        actionData: {
                            tasks: [
                                {
                                    title: `[Subtask 1] Perencanaan & Riset: ${goal.slice(0, 25)}`,
                                    description: "Langkah awal pengumpulan bahan",
                                    priority: "HIGH",
                                    dueDate: null,
                                },
                                {
                                    title: `[Subtask 2] Eksekusi & Review: ${goal.slice(0, 25)}`,
                                    description: "Implementasi dan verifikasi akhir",
                                    priority: "MEDIUM",
                                    dueDate: null,
                                },
                            ],
                        },
                    },
                ],
            });
        }

        return JSON.stringify({
            analysis: `Berdasarkan sasaran "${goal}", Anda disarankan untuk menetapkan tugas prioritas tinggi dan menjadwalkannya hari ini.`,
            scheduleRecommendation: "Alokasikan 2 jam sesi fokus di pagi hari untuk pengerjaan tugas utama.",
            proposals: [
                {
                    type: "CREATE_TASK",
                    title: `Tugas Prioritas: ${goal.slice(0, 35)}`,
                    description: `Direncanakan oleh AI Smart Planner untuk mencapai: ${goal}`,
                    reason: "Tugas ini penting untuk memulai progres sasaran harian Anda",
                    actionData: {
                        title: `Tugas Prioritas: ${goal.slice(0, 35)}`,
                        description: `Direncanakan oleh AI Smart Planner untuk: ${goal}`,
                        priority: "HIGH",
                        dueDate: null,
                    },
                },
            ],
        });
    }
}

module.exports = new AiPlannerService();
