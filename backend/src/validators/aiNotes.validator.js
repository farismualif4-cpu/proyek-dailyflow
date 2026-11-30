const { z } = require("zod");

// 1. Validasi request dari pengguna ke AI Notes Assistant
const notesAssistRequestSchema = z
    .object({
        noteId: z.string().trim().optional().nullable(),
        title: z.string().trim().max(200, "Judul maksimal 200 karakter").optional().nullable(),
        content: z.string().trim().max(20000, "Konten catatan maksimal 20.000 karakter").optional().nullable(),
        mode: z.enum(["ALL", "SUMMARY", "ACTION_POINTS", "CATEGORIZE"]).optional().default("ALL"),
    })
    .refine(
        (data) => {
            const hasNoteId = data.noteId && data.noteId.trim().length > 0;
            const hasContent = data.content && data.content.trim().length >= 5;
            return hasNoteId || hasContent;
        },
        {
            message: "Harap berikan noteId yang valid atau isi teks konten minimal 5 karakter untuk dianalisis.",
        }
    );

// 2. Validasi actionPoint dari respons AI
const actionPointItemSchema = z.object({
    title: z
        .string({ required_error: "Judul butir tindakan wajib ada" })
        .trim()
        .min(1, "Judul butir tindakan tidak boleh kosong"),
    description: z.string().trim().optional().nullable(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional().default("MEDIUM"),
    dueDate: z.string().optional().nullable(),
});

// 3. Validasi struktur respons AI Notes Assistant
const aiNotesResponseSchema = z.object({
    summary: z
        .string({ required_error: "Field 'summary' wajib ada dalam respons AI" })
        .trim()
        .min(1, "Field 'summary' tidak boleh kosong"),
    suggestedCategory: z
        .string({ required_error: "Field 'suggestedCategory' wajib ada dalam respons AI" })
        .trim()
        .min(1, "Field 'suggestedCategory' tidak boleh kosong"),
    categoryReason: z.string().trim().optional().nullable(),
    actionPoints: z.array(z.any()).optional().default([]),
});

module.exports = {
    notesAssistRequestSchema,
    actionPointItemSchema,
    aiNotesResponseSchema,
};
