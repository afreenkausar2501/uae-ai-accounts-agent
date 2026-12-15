import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bot,
  Send,
  Paperclip,
  ArrowRight,
  Sparkles,
  X,
  FileText,
  Download,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Clock,
  History,
  Loader2,
} from 'lucide-react';
import { api, extractErrorMessage, openProtectedFile } from '../services/api';
import { useCompanies } from '../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect, StatusBadge } from '../components/ui';

const EXAMPLE_COMMANDS = [
  "Process this company's documents.",
  "Enter all company information from the uploaded documents.",
  'Verify all information.',
  'Reconcile this bank statement.',
  'Check VAT filing.',
  'Check Corporate Tax filing.',
  'Find expired documents.',
  'Prepare all required compliance documents.',
  'Create a VAT invoice.',
  'Draft an FTA reconsideration letter.',
  'Prepare VAT deregistration.',
  'Apply the authorized company stamp to this approved document.',
];

const ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.xls', '.csv', '.jpg', '.jpeg', '.png', '.webp'];

interface TimelineStep {
  step: number;
  module: string;
  label: string;
  status: 'completed' | 'failed' | 'needs_approval' | 'skipped';
  detail: string;
}

interface AgentReply {
  conversationId: string;
  aiActionId: string;
  detectedModule: { module: string; route: string; label: string };
  executionMode: string;
  assistantResponse: string;
  company?: { _id: string; name: string; trn?: string } | null;
  executedModules?: string[];
  timeline?: TimelineStep[];
  completedTasks?: string[];
  failedTasks?: string[];
  missingFields?: string[];
  inconsistencies?: string[];
  extractedDocuments?: Array<{
    documentId: string | null;
    fileName: string;
    documentType: string;
    extractionMethod: string;
    confidence: number;
    storageDriver: string;
    isDuplicate: boolean;
  }>;
  generatedDocuments?: Array<{
    id: string;
    title: string;
    category: string;
    module: string;
  }>;
  approvalsCreated?: Array<{
    id: string;
    title: string;
    module: string;
    status: string;
  }>;
}

interface AIHistoryItem {
  _id: string;
  module: string;
  instruction: string;
  executionMode: string;
  status: string;
  createdAt: string;
  companyId?: { name: string };
  extractedData?: {
    generatedDocuments?: Array<{ id: string; title: string }>;
  };
}

export const AIAgentPage: React.FC = () => {
  const navigate = useNavigate();
  const { companies, refresh: refreshCompanies } = useCompanies();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [companyId, setCompanyId] = useState('');
  const [instruction, setInstruction] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [conversationId, setConversationId] = useState('');
  const [aiStatus, setAiStatus] = useState<{
    provider: string;
    configured: boolean;
    model: string;
    requiredEnvVar?: string;
    message: string;
  } | null>(null);
  const [history, setHistory] = useState<
    Array<{ role: 'user' | 'assistant'; content: string; attachments?: string[]; meta?: AgentReply }>
  >([]);
  const [processingHistory, setProcessingHistory] = useState<AIHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [processingStage, setProcessingStage] = useState('');
  const [error, setError] = useState('');
  const [lastFailedPayload, setLastFailedPayload] = useState<{ prompt: string; files: File[] } | null>(null);
  const [testingConn, setTestingConn] = useState(false);
  const [connTestMsg, setConnTestMsg] = useState('');

  const loadMeta = async () => {
    try {
      const [statusRes, actionsRes] = await Promise.all([
        api.get('/ai/status'),
        api.get('/ai/actions'),
      ]);
      setAiStatus(statusRes.data.aiStatus);
      setProcessingHistory(actionsRes.data.actions || []);
    } catch {
      // Ignore silent load errors
    }
  };

  useEffect(() => {
    loadMeta();
  }, []);

  const handleFileSelect = (selectedList: FileList | null) => {
    if (!selectedList || selectedList.length === 0) return;
    setError('');
    const nextFiles: File[] = [...files];

    for (const f of Array.from(selectedList)) {
      const ext = '.' + (f.name.split('.').pop() || '').toLowerCase();
      if (!ACCEPTED_EXTENSIONS.includes(ext)) {
        setError(`Unsupported file "${f.name}". Allowed: PDF, DOCX, XLSX, XLS, CSV, JPG, JPEG, PNG, WEBP.`);
        continue;
      }
      if (f.size > 15 * 1024 * 1024) {
        setError(`File "${f.name}" exceeds the 15 MB limit.`);
        continue;
      }
      if (!nextFiles.some((existing) => existing.name === f.name && existing.size === f.size)) {
        nextFiles.push(f);
      }
    }

    setFiles(nextFiles);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const testAIConnection = async () => {
    setTestingConn(true);
    setConnTestMsg('');
    try {
      const res = await api.post('/ai/test-connection');
      setAiStatus(res.data.aiStatus);
      setConnTestMsg(
        res.data.connected
          ? `LLM connection verified (${res.data.aiStatus.provider}).`
          : `LLM not connected: ${res.data.error || res.data.aiStatus.message}`
      );
    } catch (err) {
      setConnTestMsg(extractErrorMessage(err));
    } finally {
      setTestingConn(false);
    }
  };

  const sendCommand = async (textOverride?: string, retryFiles?: File[]) => {
    if (loading) return;
    const activeFiles = retryFiles ?? files;
    const rawPrompt = (textOverride ?? instruction).trim();

    if (!rawPrompt && activeFiles.length === 0) {
      setError('Enter an instruction or attach at least one document before clicking Send.');
      return;
    }

    const effectivePrompt =
      rawPrompt ||
      `Process ${activeFiles.length} uploaded document(s): extract company and financial data, verify records, check expiry dates, and create compliance tasks.`;

    setError('');
    setLastFailedPayload(null);
    setLoading(true);
    setUploadProgress(0);
    setProcessingStage(activeFiles.length > 0 ? 'Uploading documents to secure storage...' : 'Analyzing instruction...');

    setHistory((h) => [
      ...h,
      {
        role: 'user',
        content: effectivePrompt,
        attachments: activeFiles.map((f) => f.name),
      },
    ]);

    if (!textOverride) setInstruction('');

    try {
      let data: AgentReply;
      if (activeFiles.length > 0) {
        const fd = new FormData();
        fd.append('instruction', effectivePrompt);
        if (companyId) fd.append('companyId', companyId);
        if (conversationId) fd.append('conversationId', conversationId);
        for (const f of activeFiles) {
          fd.append('files', f);
        }

        const res = await api.post<AgentReply>('/ai/command-with-file', fd, {
          onUploadProgress: (evt) => {
            if (evt.total) {
              const pct = Math.round((evt.loaded / evt.total) * 100);
              setUploadProgress(pct);
              if (pct >= 100) {
                setProcessingStage('Extracting document content, running AI workflows & saving to Supabase...');
              }
            }
          },
        });
        data = res.data;
        setFiles([]);
      } else {
        setProcessingStage('Running automated compliance workflow...');
        const res = await api.post<AgentReply>('/ai/command', {
          instruction: effectivePrompt,
          companyId: companyId || undefined,
          conversationId: conversationId || undefined,
        });
        data = res.data;
      }

      setConversationId(data.conversationId);
      if (data.company?._id && !companyId) {
        setCompanyId(data.company._id);
      }
      setHistory((h) => [...h, { role: 'assistant', content: data.assistantResponse, meta: data }]);
      await Promise.all([loadMeta(), refreshCompanies()]);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setError(msg);
      setLastFailedPayload({ prompt: effectivePrompt, files: activeFiles });
    } finally {
      setLoading(false);
      setUploadProgress(0);
      setProcessingStage('');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-navy-900 flex items-center gap-2">
            <Bot className="w-6 h-6 text-teal-600" />
            Central UAE AI Accounts Agent
          </h1>
          <p className="text-sm text-slate-500">
            End-to-end automated accounting & tax orchestration across all 15 modules with Supabase storage and approval gates.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {aiStatus && (
            <div
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                aiStatus.configured
                  ? 'bg-teal-50 border-teal-200 text-teal-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              {aiStatus.configured ? `AI Active: ${aiStatus.provider} (${aiStatus.model})` : 'AI not configured — Rule-based fallback'}
            </div>
          )}
          <button
            type="button"
            onClick={testAIConnection}
            disabled={testingConn}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-navy-900"
          >
            {testingConn ? 'Testing...' : 'Test AI Connection'}
          </button>
        </div>
      </div>

      {aiStatus && !aiStatus.configured && (
        <AlertBanner
          type="info"
          message={`${aiStatus.message} To enable live LLM reasoning, set ${aiStatus.requiredEnvVar || 'OPENAI_API_KEY'} in your root .env file and restart the server.`}
        />
      )}
      {connTestMsg && <AlertBanner type="info" message={connTestMsg} onDismiss={() => setConnTestMsg('')} />}
      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3">
          <span>{error}</span>
          <div className="flex items-center gap-2 shrink-0">
            {lastFailedPayload && (
              <button
                type="button"
                onClick={() => sendCommand(lastFailedPayload.prompt, lastFailedPayload.files)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-600 text-white font-semibold hover:bg-rose-700"
              >
                <RefreshCw className="w-3 h-3" /> Retry
              </button>
            )}
            <button type="button" onClick={() => setError('')} className="underline">
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
        {/* Left Context & Quick Commands */}
        <div className="lg:col-span-1 space-y-4">
          <Card title="Context & Quick Commands">
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Target Company (Auto-detected if blank)</label>
                <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} includeAllOption />
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                  One-Click Workflows
                </div>
                <div className="space-y-1.5 max-h-64 overflow-y-auto scrollbar-thin">
                  {EXAMPLE_COMMANDS.map((cmd) => (
                    <button
                      key={cmd}
                      type="button"
                      disabled={loading}
                      onClick={() => sendCommand(cmd)}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-teal-50 text-xs text-slate-700 hover:text-teal-800 border border-slate-200 transition disabled:opacity-50"
                    >
                      {cmd}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Card>

          <Card title="Recent Processing History" subtitle="Saved in Supabase ai_actions">
            <div className="space-y-2 max-h-60 overflow-y-auto scrollbar-thin text-xs">
              {processingHistory.length === 0 ? (
                <p className="text-slate-400 text-center py-4">No runs recorded yet.</p>
              ) : (
                processingHistory.slice(0, 10).map((act) => (
                  <div key={act._id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-navy-900 truncate">{act.module}</span>
                      <StatusBadge status={act.status} />
                    </div>
                    <div className="text-slate-600 truncate">{act.instruction}</div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                      <History className="w-3 h-3" />
                      {act.companyId?.name || 'Portfolio'} • {new Date(act.createdAt).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>

        {/* Main Chat & Automation Workspace */}
        <Card title="AI Agent Automation Workspace" className="lg:col-span-3 flex flex-col">
          <div className="space-y-4 min-h-[380px] max-h-[540px] overflow-y-auto scrollbar-thin mb-4 pr-1">
            {history.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-400 space-y-2">
                <Bot className="w-10 h-10 mx-auto text-teal-600/60" />
                <div className="font-medium text-slate-600">Upload one or multiple UAE company documents and click Send</div>
                <div className="text-xs">Supports PDF, DOCX, XLSX, XLS, CSV, JPG, JPEG, PNG, and WEBP.</div>
              </div>
            ) : (
              history.map((msg, idx) => (
                <div
                  key={idx}
                  className={`p-4 rounded-xl text-sm ${
                    msg.role === 'user' ? 'bg-navy-900 text-white ml-10' : 'bg-slate-50 border border-slate-200 text-slate-800 mr-4'
                  }`}
                >
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {msg.attachments.map((name) => (
                        <span key={name} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-navy-800 text-teal-200 text-[11px]">
                          <FileText className="w-3 h-3" /> {name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>

                  {msg.meta && (
                    <div className="mt-4 pt-3 border-t border-slate-200 space-y-3 text-xs">
                      {/* Processing Timeline */}
                      {msg.meta.timeline && msg.meta.timeline.length > 0 && (
                        <div>
                          <div className="font-semibold text-navy-900 mb-1.5">Automated Execution Timeline</div>
                          <div className="space-y-1.5">
                            {msg.meta.timeline.map((step) => (
                              <div key={step.step} className="flex items-start gap-2 bg-white p-2 rounded-lg border border-slate-200">
                                {step.status === 'completed' ? (
                                  <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0 mt-0.5" />
                                ) : step.status === 'failed' ? (
                                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                                ) : (
                                  <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                                )}
                                <div className="flex-1">
                                  <div className="font-semibold text-navy-900">
                                    {step.step}. {step.label}
                                  </div>
                                  <div className="text-slate-600">{step.detail}</div>
                                </div>
                                <StatusBadge status={step.status} />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Missing Information Alerts */}
                      {msg.meta.missingFields && msg.meta.missingFields.length > 0 && (
                        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                          <div className="font-semibold mb-1">Missing Information / Review Required</div>
                          <ul className="list-disc pl-4 space-y-0.5">
                            {msg.meta.missingFields.map((m, i) => (
                              <li key={i}>{m}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* Generated PDFs */}
                      {msg.meta.generatedDocuments && msg.meta.generatedDocuments.length > 0 && (
                        <div>
                          <div className="font-semibold text-navy-900 mb-1.5">Generated Reports & Documents</div>
                          <div className="flex flex-wrap gap-2">
                            {msg.meta.generatedDocuments.map((doc) => (
                              <div key={doc.id} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200">
                                <FileText className="w-3.5 h-3.5 text-teal-700" />
                                <span className="font-medium text-navy-900">{doc.title}</span>
                                <button
                                  type="button"
                                  onClick={() => openProtectedFile(`/system/files/generated/${doc.id}`)}
                                  className="text-teal-700 hover:underline font-semibold ml-1"
                                >
                                  Preview
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openProtectedFile(`/system/files/generated/${doc.id}`, `${doc.title}.pdf`)}
                                  className="inline-flex items-center text-navy-700 hover:text-navy-900 ml-1"
                                  title="Download PDF"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Footer action links */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-slate-500">
                          Mode: <strong>{msg.meta.executionMode}</strong> • Primary Module: <strong>{msg.meta.detectedModule.label}</strong>
                        </span>
                        <div className="flex items-center gap-2">
                          {msg.meta.approvalsCreated && msg.meta.approvalsCreated.length > 0 && (
                            <button
                              type="button"
                              onClick={() => navigate('/approvals')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-600 text-white font-medium hover:bg-amber-700"
                            >
                              Review {msg.meta.approvalsCreated.length} Approval(s)
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => navigate(msg.meta!.detectedModule.route)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-teal-600 text-white font-medium hover:bg-teal-700"
                          >
                            Open {msg.meta.detectedModule.label}
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Upload Progress & AI Processing Indicator */}
          {loading && (
            <div className="mb-3 p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
                  {processingStage || 'Processing...'}
                </span>
                {uploadProgress > 0 && <span>{uploadProgress}%</span>}
              </div>
              {uploadProgress > 0 && (
                <div className="w-full h-1.5 bg-teal-100 rounded-full overflow-hidden">
                  <div className="h-full bg-teal-600 transition-all" style={{ width: `${uploadProgress}%` }} />
                </div>
              )}
            </div>
          )}

          {/* Attached Files Preview Chips */}
          {files.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {files.map((f, idx) => (
                <div
                  key={`${f.name}-${f.size}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-navy-50 border border-navy-200 text-xs text-navy-900"
                >
                  <FileText className="w-3.5 h-3.5 text-teal-700" />
                  <span className="font-medium max-w-[180px] truncate">{f.name}</span>
                  <span className="text-[10px] text-slate-500">({(f.size / 1024).toFixed(1)} KB)</span>
                  <button
                    type="button"
                    onClick={() => removeFile(idx)}
                    aria-label={`Remove ${f.name}`}
                    className="p-0.5 rounded hover:bg-navy-200 text-slate-600"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendCommand();
            }}
            className="border-t border-slate-200 pt-3 space-y-2"
          >
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                placeholder="Type an instruction (or attach files and click Send)..."
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-teal-600 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={loading}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 disabled:opacity-60"
              >
                <Paperclip className="w-3.5 h-3.5" />
                Attach Files {files.length > 0 ? `(${files.length})` : ''}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.docx,.xlsx,.xls,.csv,.jpg,.jpeg,.png,.webp"
                className="hidden"
                onChange={(e) => handleFileSelect(e.target.files)}
              />
              <button
                type="submit"
                disabled={loading || (!instruction.trim() && files.length === 0)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold disabled:opacity-50"
              >
                <Send className="w-4 h-4" />
                {loading ? 'Processing...' : 'Send'}
              </button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
};
