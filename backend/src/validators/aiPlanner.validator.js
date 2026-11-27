const { z } = require("zod");

// 1. Validasi request dari pengguna ke AI Planner
const plannerSuggestSchema = z.object({
    goal: z
        .string({
            required_error: "Target atau sasaran perencanaan wajib diisi",
        })
        .trim()
        .min(3, "Target minimal 3 karakter")
        .max(2000, "Target maksimal 2000 karakter"),

    taskId: z
        .string()
        .trim()
        .optional()
        .nullable(),

    conversationId: z
        .string()
        .trim()
        .optional()
        .nullable(),
});

// 2. Validasi actionData CREATE_TASK
const createTaskActionSchema = z.object({
    title: z
        .string({ required_error: "Judul tugas wajib ada pada CREATE_TASK" })
        .trim()
        .min(1, "Judul tugas tidak boleh kosong"),
    description: z.string().trim().optional().nullable(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional().default("MEDIUM"),
    dueDate: z.string().optional().nullable(),
});

// 3. Validasi actionData UPDATE_TASK
const updateTaskActionSchema = z
    .object({
        taskId: z
            .string({ required_error: "taskId wajib ada pada UPDATE_TASK" })
            .trim()
            .min(1, "taskId tidak boleh kosong"),
        title: z.string().trim().min(1).optional(),
        description: z.string().trim().optional().nullable(),
        priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional(),
        status: z.enum(["PENDING", "IN_PROGRESS", "COMPLETED"]).optional(),
        dueDate: z.string().optional().nullable(),
    })
    .refine(
        (data) =>
            data.title !== undefined ||
            data.description !== undefined ||
            data.priority !== undefined ||
            data.status !== undefined ||
            data.dueDate !== undefined,
        {
            message:
                "UPDATE_TASK harus menyertakan minimal satu field yang diperbarui (title, description, priority, status, atau dueDate)",
        }
    );

// 4. Validasi actionData BATCH_CREATE_TASKS
const batchTaskItemSchema = z.object({
    title: z
        .string({ required_error: "Judul subtugas wajib ada" })
        .trim()
        .min(1, "Judul subtugas tidak boleh kosong"),
    description: z.string().trim().optional().nullable(),
    priority: z.enum(["LOW", "MEDIUM", "HIGH"]).optional().default("MEDIUM"),
    dueDate: z.string().optional().nullable(),
});

const batchCreateTasksActionSchema = z.object({
    tasks: z
        .array(batchTaskItemSchema, {
            required_error: "Daftar tasks wajib berupa array",
        })
        .min(1, "BATCH_CREATE_TASKS minimal harus memiliki 1 subtugas"),
});

// 5. Validasi actionData DELETE_TASK
const deleteTaskActionSchema = z.object({
    taskId: z
        .string({ required_error: "taskId wajib ada pada DELETE_TASK" })
        .trim()
        .min(1, "taskId tidak boleh kosong"),
});

// 6. Validasi proposal individual (tipe, judul, dan kesesuaian actionData)
const singleProposalSchema = z
    .object({
        type: z.enum(["CREATE_TASK", "UPDATE_TASK", "BATCH_CREATE_TASKS", "DELETE_TASK"], {
            required_error: "Tipe usulan wajib diisi",
            invalid_type_error: "Tipe usulan tidak valid",
        }),
        title: z
            .string({ required_error: "Judul usulan wajib ada" })
            .trim()
            .min(1, "Judul usulan tidak boleh kosong"),
        description: z.string().trim().optional().nullable(),
        reason: z.string().trim().optional().nullable(),
        actionData: z.record(z.any(), {
            required_error: "actionData wajib berupa objek",
        }),
    })
    .superRefine((val, ctx) => {
        let result;
        switch (val.type) {
            case "CREATE_TASK":
                result = createTaskActionSchema.safeParse(val.actionData);
                break;
            case "UPDATE_TASK":
                result = updateTaskActionSchema.safeParse(val.actionData);
                break;
            case "BATCH_CREATE_TASKS":
                result = batchCreateTasksActionSchema.safeParse(val.actionData);
                break;
            case "DELETE_TASK":
                result = deleteTaskActionSchema.safeParse(val.actionData);
                break;
            default:
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `Tipe usulan tindakan tidak dikenal: ${val.type}`,
                    path: ["type"],
                });
                return;
        }

        if (!result.success) {
            result.error.issues.forEach((issue) => {
                ctx.addIssue({
                    ...issue,
                    path: ["actionData", ...issue.path],
                });
            });
        }
    });

// 7. Validasi struktur respon AI secara keseluruhan
const aiPlannerResponseSchema = z.object({
    analysis: z
        .string({ required_error: "Field 'analysis' wajib ada dalam respons AI" })
        .trim()
        .min(1, "Field 'analysis' tidak boleh kosong"),
    scheduleRecommendation: z
        .string({ required_error: "Field 'scheduleRecommendation' wajib ada dalam respons AI" })
        .trim()
        .min(1, "Field 'scheduleRecommendation' tidak boleh kosong"),
    proposals: z.array(z.any()).optional().default([]),
});

module.exports = {
    plannerSuggestSchema,
    createTaskActionSchema,
    updateTaskActionSchema,
    batchCreateTasksActionSchema,
    deleteTaskActionSchema,
    singleProposalSchema,
    aiPlannerResponseSchema,
};
