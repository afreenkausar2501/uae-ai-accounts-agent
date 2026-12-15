import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, Send, Paperclip, ArrowRight, Sparkles } from 'lucide-react';
import { api, extractErrorMessage } from '../services/api';
import { useCompanies } from '../hooks/useCompanies';
import { AlertBanner, Card, CompanySelect } from '../components/ui';

const EXAMPLE_COMMANDS = [
  "Enter this company's data.",
  "Verify this company's documents.",
  'Reconcile this bank statement.',
  'Create a VAT invoice.',
  'Prepare VAT registration declaration.',
  "Check this company's VAT filing.",
  "Check this company's Corporate Tax filing.",
  'Find all expired trade licenses.',
  'Prepare Corporate Tax registration.',
  'Create a compliance report.',
  'Draft an FTA reconsideration letter.',
  'Prepare VAT deregistration.',
  'Generate deregistration declaration.',
  'Apply the authorized company stamp to this approved document.',
];

interface AgentReply {
  conversationId: string;
  aiActionId: string;
  detectedModule: { module: string; route: string; label: string };
  executionMode: string;
  assistantResponse: string;
  suggestedFields: Record<string, unknown>;
  missingFields: string[];
  inconsistencies: string[];
  computedFigures: Record<string, unknown>;
}

export const AIAgentPage: React.FC = () => {
  const navigate = useNavigate();
  const { companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [instruction, setInstruction] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [conversationId, setConversationId] = useState('');
  const [aiStatus, setAiStatus] = useState<{ provider: string; configured: boolean; model: string; message: string } | null>(null);
  const [history, setHistory] = useState<Array<{ role: 'user' | 'assistant'; content: string; meta?: AgentReply }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/ai/status')
      .then((res) => setAiStatus(res.data.aiStatus))
      .catch(() => {});
  }, []);

  const sendCommand = async (textOverride?: string) => {
    const prompt = (textOverride ?? instruction).trim();
    if (!prompt) return;
    setError('');
    setLoading(true);
    setHistory((h) => [...h, { role: 'user', content: prompt }]);
    if (!textOverride) setInstruction('');

    try {
      let data: AgentReply;
      if (file) {
        const fd = new FormData();
        fd.append('instruction', prompt);
        if (companyId) fd.append('companyId', companyId);
        if (conversationId) fd.append('conversationId', conversationId);
        fd.append('file', file);
        const res = await api.post<AgentReply>('/ai/command-with-file', fd);
        data = res.data;
        setFile(null);
      } else {
        const res = await api.post<AgentReply>('/ai/command', {
          instruction: prompt,
          companyId: companyId || undefined,
          conversationId: conversationId || undefined,
        });
        data = res.data;
      }
      setConversationId(data.conversationId);
      setHistory((h) => [...h, { role: 'assistant', content: data.assistantResponse, meta: data }]);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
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
            Natural-language assistant connected to all 15 compliance modules, OCR extraction, and approval guardrails.
          </p>
        </div>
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
      </div>

      {aiStatus && !aiStatus.configured && <AlertBanner type="info" message={aiStatus.message} />}
      {error && <AlertBanner type="error" message={error} onDismiss={() => setError('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
        <Card title="Context & Quick Commands" className="lg:col-span-1">
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Target Company (Optional)</label>
              <CompanySelect companies={companies} value={companyId} onChange={setCompanyId} includeAllOption />
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                Example Instructions
              </div>
              <div className="space-y-1.5 max-h-80 overflow-y-auto scrollbar-thin">
                {EXAMPLE_COMMANDS.map((cmd) => (
                  <button
                    key={cmd}
                    onClick={() => sendCommand(cmd)}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-teal-50 text-xs text-slate-700 hover:text-teal-800 border border-slate-200 transition"
                  >
                    {cmd}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </Card>

        <Card title="AI Agent Workspace" className="lg:col-span-3 flex flex-col">
          <div className="space-y-4 min-h-[340px] max-h-[480px] overflow-y-auto scrollbar-thin mb-4 pr-1">
            {history.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-400">
                Type an instruction below or attach a PDF, Excel, CSV, or image document to analyze.
              </div>
            ) : (
              history.map((msg, idx) => (
                <div
                  key={idx}
                  className={`p-4 rounded-xl text-sm ${
                    msg.role === 'user' ? 'bg-navy-900 text-white ml-12' : 'bg-slate-50 border border-slate-200 text-slate-800 mr-6'
                  }`}
                >
                  <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>
                  {msg.meta && (
                    <div className="mt-3 pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-500">
                        Mode: <strong>{msg.meta.executionMode}</strong> • Module: <strong>{msg.meta.detectedModule.label}</strong>
                      </span>
                      <button
                        onClick={() => navigate(msg.meta!.detectedModule.route)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-teal-600 text-white font-medium hover:bg-teal-700"
                      >
                        Open {msg.meta.detectedModule.label}
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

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
                placeholder="Ask the UAE AI Agent (e.g., 'Check this company's VAT filing' or 'Find all expired trade licenses')..."
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-sm focus:border-teal-600 focus:outline-none"
              />
              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">
                <Paperclip className="w-3.5 h-3.5" />
                {file ? file.name.slice(0, 18) : 'Attach File'}
                <input type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
              </label>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-sm font-semibold disabled:opacity-60"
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
