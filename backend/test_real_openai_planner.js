const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const prisma = require("./src/config/prisma");
const aiPlannerService = require("./src/services/aiPlanner.service");

async function runRealOpenAiTest() {
    console.log("==================================================================");
    console.log("   VERIFIKASI INTEGRASI REAL OPENAI API - SMART TASK PLANNER      ");
    console.log("==================================================================\n");

    const apiKey = process.env.OPENAI_API_KEY;

    // Keamanan: Cek keberadaan API key tanpa pernah mencetak nilainya ke terminal/log
    if (!apiKey || apiKey.trim() === "" || apiKey.includes("your-actual-api-key")) {
        console.log("ℹ️ STATUS: OPENAI_API_KEY belum dikonfigurasi pada backend/.env.");
        console.log("ℹ️ Panduan: Tambahkan baris OPENAI_API_KEY=sk-... pada backend/.env Anda.");
        console.log("ℹ️ Proteksi Backend: Server aman dari kebocoran key dan dilarang mencetak nilai rahasia.");
        console.log("\n[SKIP] Pengujian real OpenAI API dilewati karena kunci belum disediakan.");
        return { success: false, reason: "KEY_NOT_CONFIGURED" };
    }

    console.log("🔒 Status Kunci: Terkonfigurasi secara lokal (Nilai dirahasiakan & diproteksi).");
    console.log(`🤖 Model yang Digunakan: ${process.env.OPENAI_MODEL || "gpt-4o-mini"}`);
    console.log("🌐 Mengirim permintaan nyata ke https://api.openai.com via OpenAI SDK...\n");

    let testUser = null;
    try {
        // ATURAN 6: Pastikan bukan environment test mock atau dev fallback
        process.env.NODE_ENV = "development";
        delete process.env.TEST_USE_AI_MOCK;
        delete process.env.AI_DEV_FALLBACK;

        // Siapkan user temporer untuk pengujian konteks nyata
        const timestamp = Date.now();
        testUser = await prisma.user.create({
            data: {
                name: "Real AI Tester",
                email: `real_ai_tester_${timestamp}@dailyflow.com`,
                password: "hashedpassword123",
            },
        });

        // Buat satu task awal untuk konteks perencana
        await prisma.task.create({
            data: {
                userId: testUser.id,
                title: "Belajar Dasar JavaScript & Node.js",
                priority: "HIGH",
                status: "COMPLETED",
            },
        });

        const goal = "Rancang rencana belajar Docker container dan implementasi CI/CD untuk pemula";

        const startTime = Date.now();
        const result = await aiPlannerService.planTasks({
            userId: testUser.id,
            goal,
        });
        const duration = Date.now() - startTime;

        console.log(`✅ [SUKSES] Respons nyata diterima dari OpenAI dalam ${duration}ms!`);
        console.log("\n--- BUKTI RESPONS NYATA (NON-MOCK) ---");
        console.log(`1. Analisis AI: "${result.analysis ? result.analysis.slice(0, 150) + "..." : "(kosong)"}"`);
        console.log(`2. Rekomendasi Jadwal: "${result.scheduleRecommendation ? result.scheduleRecommendation.slice(0, 150) + "..." : "(kosong)"}"`);
        console.log(`3. Jumlah Usulan Tindakan (Proposals): ${result.proposals ? result.proposals.length : 0} item`);

        if (result.proposals && result.proposals.length > 0) {
            result.proposals.forEach((p, idx) => {
                console.log(`   [Proposal ${idx + 1}] Tipe: ${p.type} | Judul: "${p.title}" | Status: ${p.status}`);
            });
        }

        // Verifikasi struktur JSON valid dan dinamis
        const isNonMock = result.analysis && !result.analysis.includes("MOCK_PLANNER") && result.proposals.length > 0;
        if (isNonMock) {
            console.log("\n✅ [VERIFIKASI VALID]: Terbukti respons dinamis murni dari OpenAI Responses API.");
        }

        return { success: true, duration, proposalsCount: result.proposals.length };
    } catch (err) {
        // ATURAN 5: Sanitasi pesan error agar API Key tidak pernah bocor
        const sanitizedMessage = (err.message || "").replace(/sk-[a-zA-Z0-9_\-]{15,}/g, "sk-***REDACTED***");
        console.error("❌ [ERROR] Panggilan ke OpenAI API gagal:", sanitizedMessage);
        if (err.status === 401) {
            console.error("   Detail: API Key tidak valid atau telah kedaluwarsa pada OpenAI.");
        }
        return { success: false, error: sanitizedMessage };
    } finally {
        // ATURAN 4: Bersihkan semua data pengujian secara aman dan menyeluruh
        if (testUser?.id) {
            try {
                await prisma.aiActionProposal.deleteMany({ where: { userId: testUser.id } });
                await prisma.aiUsageLog.deleteMany({ where: { userId: testUser.id } });
                await prisma.aiMessage.deleteMany({ where: { conversation: { userId: testUser.id } } });
                await prisma.aiConversation.deleteMany({ where: { userId: testUser.id } });
                await prisma.reminder.deleteMany({ where: { userId: testUser.id } });
                await prisma.habitLog.deleteMany({ where: { habit: { userId: testUser.id } } });
                await prisma.habit.deleteMany({ where: { userId: testUser.id } });
                await prisma.note.deleteMany({ where: { userId: testUser.id } });
                await prisma.task.deleteMany({ where: { userId: testUser.id } });
                await prisma.user.deleteMany({ where: { id: testUser.id } });
                console.log("🧹 Seluruh data pengujian berhasil dibersihkan dari database.");
            } catch (cleanupErr) {
                console.warn("⚠️ Kendala pembersihan data pengujian:", cleanupErr.message);
            }
        }
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    runRealOpenAiTest().then(() => process.exit(0));
}

module.exports = runRealOpenAiTest;
