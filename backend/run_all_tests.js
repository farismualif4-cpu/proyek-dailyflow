const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const { spawn } = require("child_process");
const app = require("./src/server");

console.log("================================================================");
console.log("   DAILYFLOW BACKEND - MASTER INTEGRATION TEST RUNNER          ");
console.log("================================================================\n");

const tests = [
    { name: "1. Authentication API", script: "test_auth_api.js" },
    { name: "2. Task CRUD API", script: "test_tasks_api.js" },
    { name: "3. Notes API", script: "test_notes_api.js" },
    { name: "4. Habit Tracker API", script: "test_habits_api.js" },
    { name: "5. Reminder API", script: "test_reminders_api.js" },
    { name: "6. Dashboard API", script: "test_dashboard_api.js" },
    { name: "7. AI Foundation API (Stage 1)", script: "test_ai_foundation.js" },
    { name: "8. AI Smart Task Planner & Action Engine (Stage 3)", script: "test_ai_smart_planner.js" },
    { name: "9. AI Notes Assistant (Stage 4)", script: "test_ai_notes_assistant.js" },
];

function runTest(script, apiUrl) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [script], {
            cwd: __dirname,
            env: { ...process.env, TEST_API_URL: apiUrl },
            stdio: "inherit",
        });
        child.on("close", (code) => {
            resolve(code === 0);
        });
        child.on("error", (err) => {
            console.error("Gagal menjalankan script pengujian:", err);
            resolve(false);
        });
    });
}

async function main() {
    let server;
    let serverPort;

    // Pastikan koneksi database aktif dengan retry (mengantisipasi cold-start Neon)
    const prisma = require("./src/config/prisma");
    let dbReady = false;
    for (let attempt = 1; attempt <= 6; attempt++) {
        try {
            process.stdout.write(`Menghubungkan ke database Neon (percobaan ${attempt}/6)... `);
            await prisma.$queryRawUnsafe("SELECT 1");
            console.log("Terhubung!\n");
            dbReady = true;
            break;
        } catch (dbErr) {
            console.log("Menunggu database aktif...");
            await new Promise((r) => setTimeout(r, 2500));
        }
    }
    if (!dbReady) {
        console.log("⚠️ Koneksi awal ke database masih lambat, test tetap dilanjutkan...\n");
    }

    // Start server on an ephemeral port assigned by the OS for clean integration testing
    try {
        await new Promise((resolve, reject) => {
            server = app.listen(0, "127.0.0.1", () => {
                serverPort = server.address().port;
                console.log(`ℹ️ Server integrasi backend berjalan bersih di port ${serverPort}`);
                resolve();
            });
            server.on("error", reject);
        });
    } catch (e) {
        console.error("Gagal memulai server test:", e);
        process.exit(1);
    }

    const apiUrl = `http://127.0.0.1:${serverPort}/api`;
    let allPassed = true;

    for (const t of tests) {
        console.log(`\n>>> MENJALANKAN TEST: ${t.name} (${t.script})`);
        const passed = await runTest(t.script, apiUrl);
        if (passed) {
            console.log(`>>> HASIL: SUKSES (${t.name})`);
        } else {
            console.error(`>>> HASIL: GAGAL (${t.name})`);
            allPassed = false;
        }
    }

    console.log("\n================================================================");
    if (allPassed) {
        console.log(`🎉 SELURUH TEST SUITE BACKEND (${tests.length} MODUL) BERHASIL 100%!`);
    } else {
        console.error("❌ BEBERAPA TEST GAGAL, SILAKAN PERIKSA LOG DI ATAS.");
    }
    console.log("================================================================");

    if (server) {
        if (typeof server.closeAllConnections === "function") {
            server.closeAllConnections();
        }
        await new Promise((resolve) => server.close(resolve));
        console.log("ℹ️ Server integrasi berhasil dihentikan (tidak ada proses tertinggal).");
    }

    process.exit(allPassed ? 0 : 1);
}

main();
