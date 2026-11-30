import { useState } from 'react';
import {
  Sparkles,
  X,
  Loader2,
  AlertCircle,
  FileText,
  Tag,
  CheckCircle,
  Copy,
  Check,
  CheckSquare,
} from 'lucide-react';
import { aiAPI } from '../../services/api';
import ActionProposalCard from './ActionProposalCard';

const AiNotesAssistantModalContent = ({
  onClose,
  selectedNote = null,
  draftContent = '',
  draftTitle = '',
  onApplyCategory = null,
  onApplySummary = null,
  onTasksChanged = null,
}) => {
  const [mode, setMode] = useState('ALL');
  const [contentToAnalyze, setContentToAnalyze] = useState(
    selectedNote?.content || draftContent || ''
  );
  const [titleToAnalyze, setTitleToAnalyze] = useState(
    selectedNote?.title || draftTitle || ''
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [appliedCategorySuccess, setAppliedCategorySuccess] = useState(false);

  const handleAnalyze = async () => {
    if (!contentToAnalyze.trim() && !selectedNote?.id) {
      setError('Harap masukkan isi catatan minimal 5 karakter untuk dianalisis.');
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const payload = {
        mode,
        title: titleToAnalyze.trim() || undefined,
        content: contentToAnalyze.trim() || undefined,
        noteId: selectedNote?.id || undefined,
      };

      const res = await aiAPI.assistNotes(payload);
      if (res.data.success) {
        setResult(res.data.data);
      }
    } catch (err) {
      console.error('AI Notes Assistant Error:', err);
      const resErr = err.response?.data;
      setError(
        resErr?.message ||
          'Terjadi kesalahan saat memproses catatan dengan AI. Pastikan format teks memadai.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleCopySummary = (summaryText) => {
    if (!summaryText) return;
    navigator.clipboard.writeText(summaryText);
    setCopiedSummary(true);
    setTimeout(() => setCopiedSummary(false), 2000);
  };

  const handleApplyCategoryClick = (category) => {
    if (onApplyCategory) {
      onApplyCategory(category);
      setAppliedCategorySuccess(true);
      setTimeout(() => setAppliedCategorySuccess(false), 3000);
    }
  };

  const handleApplySummaryClick = (summaryText) => {
    if (onApplySummary) {
      onApplySummary(summaryText);
    }
  };

  return (
    <div className="modal-overlay" style={{ zIndex: 65 }}>
      <div
        className="modal-content"
        style={{
          maxWidth: 680,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Header Modal */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: '8px',
                background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#fff',
              }}
            >
              <Sparkles size={18} />
            </div>
            <div>
              <h3 className="modal-title" style={{ fontSize: '1.1rem' }}>
                AI Notes Assistant
              </h3>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                {selectedNote
                  ? `Menganalisis: "${selectedNote.title}"`
                  : 'Rangkuman cerdas, saran kategori, dan ekstraksi butir tugas'}
              </p>
            </div>
          </div>
          <button
            className="btn-icon-sm"
            onClick={onClose}
            aria-label="Tutup"
            disabled={loading}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body Modal */}
        <div
          className="modal-body"
          style={{
            overflowY: 'auto',
            padding: '1.25rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '1.25rem',
          }}
        >
          {/* Mode Selector */}
          <div>
            <label className="form-label" style={{ marginBottom: '0.5rem' }}>
              Mode Asisten AI:
            </label>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: '0.5rem',
              }}
            >
              {[
                { id: 'ALL', label: 'Analisis Penuh', desc: 'Rangkum + Kategori + Tugas' },
                { id: 'SUMMARY', label: 'Rangkum Cerdas', desc: 'Hanya Smart Summary' },
                { id: 'ACTION_POINTS', label: 'Ekstrak Tugas', desc: 'To-do Action Points' },
                { id: 'CATEGORIZE', label: 'Saran Kategori', desc: 'Auto Categorization' },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setMode(item.id)}
                  style={{
                    padding: '0.5rem 0.6rem',
                    borderRadius: '8px',
                    border:
                      mode === item.id
                        ? '2px solid var(--accent)'
                        : '1px solid var(--border-color)',
                    backgroundColor:
                      mode === item.id ? 'var(--accent-light)' : 'var(--card-bg)',
                    color: mode === item.id ? 'var(--accent)' : 'var(--text-primary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    transition: 'all 0.2s',
                  }}
                >
                  <div style={{ fontSize: '0.85rem', fontWeight: 600 }}>{item.label}</div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    {item.desc}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Pratinjau / Input Konten Catatan */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">
              Judul Catatan:{' '}
              <span style={{ color: 'var(--text-muted)', fontWeight: 'normal' }}>
                (Opsional)
              </span>
            </label>
            <input
              type="text"
              className="form-input"
              placeholder="Contoh: Notula Rapat Sprint Mingguan"
              value={titleToAnalyze}
              onChange={(e) => setTitleToAnalyze(e.target.value)}
              disabled={loading}
              style={{ marginBottom: '0.75rem' }}
            />

            <label className="form-label">Isi Catatan yang Dianalisis *</label>
            <textarea
              className="form-textarea"
              rows={4}
              placeholder="Tuliskan atau tempelkan isi catatan yang ingin dirangkum dan diekstrak tugasnya..."
              value={contentToAnalyze}
              onChange={(e) => setContentToAnalyze(e.target.value)}
              disabled={loading}
            />
          </div>

          {/* Tombol Eksekusi Analisis */}
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleAnalyze}
            disabled={loading || (!contentToAnalyze.trim() && !selectedNote?.id)}
            style={{
              padding: '0.75rem 1rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '0.5rem',
              fontWeight: 600,
            }}
          >
            {loading ? (
              <>
                <Loader2 size={18} className="spin" /> Menganalisis Catatan dengan AI...
              </>
            ) : (
              <>
                <Sparkles size={18} /> Jalankan AI Notes Assistant
              </>
            )}
          </button>

          {/* Error Banner */}
          {error && (
            <div
              className="alert-error"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.6rem',
                fontSize: '0.85rem',
              }}
            >
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>{error}</div>
            </div>
          )}

          {/* Hasil Analisis AI */}
          {result && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '1.25rem',
                borderTop: '1px solid var(--border-color)',
                paddingTop: '1.25rem',
              }}
            >
              {/* 1. AI Smart Summary */}
              {result.summary && (
                <div
                  style={{
                    backgroundColor: 'var(--card-bg)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '10px',
                    padding: '1rem',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: '0.6rem',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        fontWeight: 600,
                        fontSize: '0.9rem',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <FileText size={16} color="var(--accent)" />
                      Smart Summary (Rangkuman Cerdas)
                    </div>
                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleCopySummary(result.summary)}
                        title="Salin Rangkuman"
                      >
                        {copiedSummary ? <Check size={13} color="var(--success)" /> : <Copy size={13} />}
                        {copiedSummary ? 'Disalin!' : 'Salin'}
                      </button>
                      {onApplySummary && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => handleApplySummaryClick(result.summary)}
                          title="Tambahkan ke Catatan"
                        >
                          <CheckCircle size={13} /> Gunakan di Catatan
                        </button>
                      )}
                    </div>
                  </div>
                  <p
                    style={{
                      margin: 0,
                      fontSize: '0.85rem',
                      lineHeight: 1.6,
                      color: 'var(--text-primary)',
                      whiteSpace: 'pre-line',
                    }}
                  >
                    {result.summary}
                  </p>
                </div>
              )}

              {/* 2. Auto Categorization */}
              {result.suggestedCategory && (
                <div
                  style={{
                    backgroundColor: 'var(--card-bg)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '10px',
                    padding: '1rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.75rem',
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        fontWeight: 600,
                        fontSize: '0.9rem',
                        marginBottom: '0.35rem',
                      }}
                    >
                      <Tag size={16} color="var(--accent)" />
                      Rekomendasi Kategori:
                      <span
                        className="badge badge-pending"
                        style={{
                          fontSize: '0.85rem',
                          padding: '0.2rem 0.6rem',
                          fontWeight: 700,
                        }}
                      >
                        {result.suggestedCategory}
                      </span>
                    </div>
                    {result.categoryReason && (
                      <p
                        style={{
                          margin: 0,
                          fontSize: '0.78rem',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {result.categoryReason}
                      </p>
                    )}
                  </div>

                  {onApplyCategory && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleApplyCategoryClick(result.suggestedCategory)}
                      disabled={appliedCategorySuccess}
                      style={{
                        borderColor: appliedCategorySuccess ? 'var(--success)' : undefined,
                        color: appliedCategorySuccess ? 'var(--success)' : undefined,
                      }}
                    >
                      {appliedCategorySuccess ? (
                        <>
                          <Check size={14} /> Kategori Diterapkan!
                        </>
                      ) : (
                        <>
                          <Tag size={14} /> Terapkan Kategori Ini
                        </>
                      )}
                    </button>
                  )}
                </div>
              )}

              {/* 3. Action Points Proposals */}
              {result.proposals && result.proposals.length > 0 && (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: '0.75rem',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        fontWeight: 600,
                        fontSize: '0.9rem',
                      }}
                    >
                      <CheckSquare size={16} color="var(--accent)" />
                      Usulan Butir Tindakan (Action Points)
                      <span className="badge badge-pending">
                        {result.proposals.length} Menunggu Persetujuan
                      </span>
                    </div>
                  </div>

                  <p
                    style={{
                      fontSize: '0.78rem',
                      color: 'var(--text-muted)',
                      marginBottom: '0.75rem',
                    }}
                  >
                    Usulan di bawah belum disimpan sebagai tugas aktif. Klik <strong>Terapkan Usulan</strong> untuk membuat tugas di daftar Anda.
                  </p>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {result.proposals.map((proposal) => (
                      <ActionProposalCard
                        key={proposal.id}
                        proposal={proposal}
                        onActionSuccess={() => {
                          if (onTasksChanged) onTasksChanged();
                        }}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Modal */}
        <div className="modal-footer" style={{ borderTop: '1px solid var(--border-color)' }}>
          <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
            Data catatan aman dan tidak diubah tanpa persetujuan Anda.
          </span>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};

const AiNotesAssistantModal = (props) => {
  if (!props.isOpen) return null;
  const key = props.selectedNote?.id || props.draftTitle || props.draftContent || 'notes-ai-modal';
  return <AiNotesAssistantModalContent key={key} {...props} />;
};

export default AiNotesAssistantModal;
