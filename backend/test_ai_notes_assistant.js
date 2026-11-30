process.env.NODE_ENV = "test";
process.env.TEST_USE_AI_MOCK = "true";

const http = require("http");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const prisma = require("./src/config/prisma");
const app = require("./src/server");

let server;
let serverPort;

const makeRequest = (method, endpoint, body = null, token = null) => {
    return new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : null;
        const options = {
            hostname: "127.0.0.1",
            port: serverPort,
            path: `/api${endpoint}`,
            method: method.toUpperCase(),
            headers: { "Content-Type": "application/json" },
        };
        if (token) options.headers["Authorization"] = `Bearer ${token}`;
        if (payload) options.headers["Content-Length"] = Buffer.byteLength(payload);

        const req = http.request(options, (res) => {
            let data = "";
            res.on("data", (chunk) => (data += chunk));
            res.on("end", () => {
                let json;
                try {
                    json = JSON.parse(data);
                } catch (e) {
                    json = data;
                }
                resolve({ status: res.statusCode, body: json });
            });
        });
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
    });
};

async function runAiNotesAssistantTests() {
    console.log("==================================================================");
    console.log("   AUTOMATED TESTING - STAGE 4: AI NOTES ASSISTANT               ");
    console.log("==================================================================");

    let totalPass = 0;
    let totalFail = 0;
    const assert = (cond, name, details = "") => {
        if (cond) {
            console.log(`✅ [PASS] ${name}`);
            totalPass++;
        } else {
            console.error(`❌ [FAIL] ${name} | ${details}`);
            totalFail++;
        }
    };

    const timestamp = Date.now();
    const emailA = `notes_user_a_${timestamp}@dailyflow.com`;
    const emailB = `notes_user_b_${timestamp}@dailyflow.com`;
    let userA, userB, tokenA, tokenB;
    let noteAId;

    try {
        console.log("Menghubungkan ke database...");
        let connected = false;
        for (let i = 0; i < 5; i++) {
            try {
                await prisma.$queryRawUnsafe("SELECT 1");
                connected = true;
                break;
            } catch (connErr) {
                console.log(`[Neon Retry ${i + 1}] Menunggu database aktif...`);
                await new Promise((r) => setTimeout(r, 2500));
            }
        }
        if (!connected) throw new Error("Gagal terhubung ke database Neon.");
        console.log("Database terhubung!");

        // Start isolated server
        await new Promise((resolve, reject) => {
            server = app.listen(0, "127.0.0.1", () => {
                serverPort = server.address().port;
                console.log(`ℹ️ Test server listening on 127.0.0.1:${serverPort}`);
                resolve();
            });
            server.on("error", reject);
        });

        // 0. Persiapan Akun Pengguna
        const regA = await makeRequest("POST", "/auth/register", {
            name: "User A (Notes AI Tester)",
            email: emailA,
            password: "password123",
        });
        tokenA = regA.body.token;
        userA = regA.body.user;

        const regB = await makeRequest("POST", "/auth/register", {
            name: "User B (Notes AI Tester)",
            email: emailB,
            password: "password123",
        });
        tokenB = regB.body.token;
        userB = regB.body.user;

        assert(userA?.id && userB?.id, "0. Persiapan: Registrasi User A dan User B berhasil");

        // 1. Request tanpa token -> 401
        const test1 = await makeRequest("POST", "/ai/notes/assist", {
            content: "Catatan evaluasi sprint mingguan tim backend",
        });
        assert(test1.status === 401, "1. POST /api/ai/notes/assist tanpa autentikasi ditolak (401 Unauthorized)");

        // 2. Request tanpa noteId dan tanpa content -> 400
        const test2 = await makeRequest("POST", "/ai/notes/assist", {}, tokenA);
        assert(test2.status === 400, "2. Request tanpa noteId dan tanpa content ditolak oleh Zod (400 Bad Request)");

        // 3. Request dengan content < 5 karakter -> 400
        const test3 = await makeRequest("POST", "/ai/notes/assist", { content: "hai" }, tokenA);
        assert(test3.status === 400, "3. Request dengan teks < 5 karakter ditolak (400 Bad Request)");

        // 4. Analisis teks bebas (drafting mode) -> 200
        const test4 = await makeRequest("POST", "/ai/notes/assist", {
            title: "Ide Fitur Baru DailyFlow",
            content: "Kita perlu menambahkan fitur export PDF pada laporan mingguan dan sinkronisasi Google Calendar untuk reminder.",
            mode: "ALL",
        }, tokenA);

        assert(
            test4.status === 200 &&
            test4.body.success === true &&
            test4.body.data.summary &&
            test4.body.data.suggestedCategory &&
            Array.isArray(test4.body.data.actionPoints) &&
            Array.isArray(test4.body.data.proposals),
            "4. Analisis draft teks menghasilkan Smart Summary, saran kategori, dan usulan tugas berstatus PENDING"
        );

        // 5. User A membuat catatan nyata di database
        const createNoteRes = await makeRequest("POST", "/notes", {
            title: "Notula Rapat Arsitektur Microservices",
            content: "Tim sepakat memisahkan service notifikasi. Perlu dibuat unit test untuk queue broker dan konfigurasi Redis caching.",
            category: "Teknis",
        }, tokenA);
        noteAId = createNoteRes.body.data.id;
        assert(createNoteRes.status === 201 && noteAId, "5. User A berhasil membuat catatan baru di database");

        // 6. Analisis catatan tersimpan menggunakan noteId -> 200
        const taskCountBefore = await prisma.task.count({ where: { userId: userA.id } });
        const test6 = await makeRequest("POST", "/ai/notes/assist", {
            noteId: noteAId,
            mode: "ALL",
        }, tokenA);

        assert(
            test6.status === 200 &&
            test6.body.success === true &&
            test6.body.data.summary &&
            test6.body.data.suggestedCategory === "Kerja" &&
            test6.body.data.proposals.length > 0,
            "6. Analisis via noteId berhasil mengekstrak judul, konten, dan menghasilkan proposal CREATE_TASK"
        );

        // 7. Integritas Keamanan: Catatan asli TIDAK diubah atau dihapus oleh AI
        const noteCheck = await prisma.note.findUnique({ where: { id: noteAId } });
        assert(
            noteCheck.title === "Notula Rapat Arsitektur Microservices" &&
            noteCheck.category === "Teknis",
            "7. Integritas Terjamin: AI tidak mengubah judul, kategori, atau isi catatan tanpa konfirmasi pengguna"
        );

        // 8. Integritas Keamanan: Usulan tindakan (action points) belum mengubah tabel Task
        const taskCountAfter = await prisma.task.count({ where: { userId: userA.id } });
        assert(
            taskCountBefore === taskCountAfter,
            "8. Integritas Terjamin: Usulan AI berstatus PENDING dan belum membuat record di tabel Task"
        );

        // 9. Keamanan Multi-Tenant: User B dilarang menganalisis catatan User A (404)
        const test9 = await makeRequest("POST", "/ai/notes/assist", {
            noteId: noteAId,
        }, tokenB);
        assert(
            test9.status === 404 && test9.body.success === false,
            "9. Keamanan Multi-Tenant: User B dilarang mengakses/menganalisis catatan User A (404 Not Found)"
        );

        // 10. Alur Persetujuan (Action Approval Engine): Menyetujui usulan CREATE_TASK hasil ekstrak catatan
        const proposalToApprove = test6.body.data.proposals[0];
        const approveRes = await makeRequest("POST", `/ai/proposals/${proposalToApprove.id}/approve`, null, tokenA);
        assert(
            approveRes.status === 200 &&
            approveRes.body.success === true &&
            approveRes.body.data.proposal.status === "APPROVED",
            "10. Usulan CREATE_TASK hasil catatan berhasil disetujui melalui Action Approval Engine"
        );

        // 11. Verifikasi tugas baru tersimpan di database dengan kepemilikan userId User A
        const createdTask = await prisma.task.findFirst({
            where: { userId: userA.id, title: proposalToApprove.actionData.title },
        });
        assert(
            createdTask !== null && createdTask.userId === userA.id,
            "11. Tugas baru tersimpan di database dengan userId sah setelah persetujuan eksplisit"
        );

        // 12. Menolak usulan tindakan hasil catatan
        if (test6.body.data.proposals.length > 1) {
            const proposalToReject = test6.body.data.proposals[1];
            const rejectRes = await makeRequest("POST", `/ai/proposals/${proposalToReject.id}/reject`, null, tokenA);
            assert(
                rejectRes.status === 200 &&
                rejectRes.body.data.status === "REJECTED",
                "12. Penolakan usulan tindakan berhasil mengubah status menjadi REJECTED"
            );
        } else {
            console.log("ℹ️ (Skenario 12 dilewati karena hanya ada 1 proposal)");
        }

        // 13. Proteksi Eksekusi Ulang (Idempotensi)
        const reApproveRes = await makeRequest("POST", `/ai/proposals/${proposalToApprove.id}/approve`, null, tokenA);
        assert(
            reApproveRes.status === 400,
            "13. Usulan yang sudah disetujui dilarang dieksekusi ulang (400 Bad Request)"
        );

        // 14. Negative Test: Respons AI berformat JSON rusak/invalid ditolak (502) tanpa dummy fallback
        const invalidJsonRes = await makeRequest("POST", "/ai/notes/assist", {
            content: "TEST_INVALID_JSON: periksa penanganan error json rusak",
        }, tokenA);
        assert(
            invalidJsonRes.status === 502 &&
            invalidJsonRes.body.success === false &&
            invalidJsonRes.body.message.includes("bukan JSON yang valid"),
            "14. Respons AI berformat JSON rusak ditolak dengan HTTP 502 (tanpa membuat dummy fallback)"
        );

        // 15. Negative Test: Action point invalid disaring dan TIDAK disimpan ke database
        const invalidActionRes = await makeRequest("POST", "/ai/notes/assist", {
            content: "TEST_INVALID_ACTION_DATA: periksa penyaringan butir tindakan tanpa judul",
        }, tokenA);
        assert(
            invalidActionRes.status === 200 &&
            invalidActionRes.body.success === true &&
            invalidActionRes.body.data.actionPoints.length === 1 &&
            invalidActionRes.body.data.actionPoints[0].title === "Tindakan Valid",
            "15. Action point tanpa judul otomatis disaring dan hanya tindakan valid yang diproses"
        );

        // 16. Kuota AI ter-update dan tercatat
        const quotaRes = await makeRequest("GET", "/ai/quota", null, tokenA);
        assert(
            quotaRes.status === 200 &&
            quotaRes.body.data.used > 0 &&
            quotaRes.body.data.limit === 30,
            "16. Kuota AI pengguna terpotong secara akurat setelah pemanggilan AI Notes Assistant"
        );

        console.log(`\n==================================================================`);
        console.log(`HASIL TEST STAGE 4 (AI NOTES ASSISTANT): ${totalPass} PASS, ${totalFail} FAIL`);
        console.log(`==================================================================`);
        return totalFail === 0;
    } catch (err) {
        console.error("AI Notes Assistant Test Error:", err);
        return false;
    } finally {
        try {
            if (emailA) {
                await prisma.aiActionProposal.deleteMany({ where: { user: { email: emailA } } });
                await prisma.note.deleteMany({ where: { user: { email: emailA } } });
                await prisma.task.deleteMany({ where: { user: { email: emailA } } });
                await prisma.user.deleteMany({ where: { email: emailA } });
            }
            if (emailB) {
                await prisma.user.deleteMany({ where: { email: emailB } });
            }
        } catch (cleanupErr) {
            console.error("Cleanup error:", cleanupErr.message);
        }

        if (server) {
            if (typeof server.closeAllConnections === "function") {
                server.closeAllConnections();
            }
            server.close();
        }
        await prisma.$disconnect();
    }
}

if (require.main === module) {
    runAiNotesAssistantTests().then((ok) => process.exit(ok ? 0 : 1));
}

module.exports = runAiNotesAssistantTests;
