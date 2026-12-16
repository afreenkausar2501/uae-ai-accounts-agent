import React, { useMemo, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { lintGutter, linter, Diagnostic } from '@codemirror/lint';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView } from '@codemirror/view';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  Maximize2,
  Minimize2,
  Moon,
  RotateCcw,
  Save,
  Sun,
  Wand2,
  XCircle,
} from 'lucide-react';

export interface ClientValidationReport {
  syntaxValid: boolean;
  syntaxError?: {
    message: string;
    line: number;
    column: number;
  };
  schemaValid: boolean;
  businessValid: boolean;
  schemaErrors: string[];
  businessErrors: string[];
  businessWarnings: string[];
  parsedObject?: Record<string, any>;
}

/**
 * Computes exact 1-based line and column from JSON.parse SyntaxError across V8 / browser / jsdom runtimes.
 */
export function inspectJsonSyntaxAndRules(rawText: string): ClientValidationReport {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      syntaxValid: false,
      syntaxError: { message: 'JSON payload cannot be empty.', line: 1, column: 1 },
      schemaValid: false,
      businessValid: false,
      schemaErrors: ['Payload is empty.'],
      businessErrors: [],
      businessWarnings: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
    let line = 1;
    let column = 1;

    const lineColMatch = msg.match(/line\s+(\d+)\s+column\s+(\d+)/i);
    const posMatch = msg.match(/position\s+(\d+)/i);
    if (lineColMatch) {
      line = Number(lineColMatch[1]);
      column = Number(lineColMatch[2]);
    } else if (posMatch) {
      const pos = Math.min(Number(posMatch[1]), rawText.length);
      const slice = rawText.slice(0, pos);
      const lines = slice.split('\n');
      line = lines.length;
      column = lines[lines.length - 1].length + 1;
    } else {
      // Fallback scan for first unexpected line
      const rawLines = rawText.split('\n');
      line = Math.max(1, rawLines.findIndex((l) => l.trim().length > 0) + 1);
      column = 1;
    }

    return {
      syntaxValid: false,
      syntaxError: { message: msg, line, column },
      schemaValid: false,
      businessValid: false,
      schemaErrors: [`JSON Syntax Error at Line ${line}, Column ${column}: ${msg}`],
      businessErrors: [],
      businessWarnings: [],
    };
  }

  const schemaErrors: string[] = [];
  const businessErrors: string[] = [];
  const businessWarnings: string[] = [];

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      syntaxValid: true,
      schemaValid: false,
      businessValid: false,
      schemaErrors: ['Root JSON value must be an object containing UAE tax rule sections.'],
      businessErrors: [],
      businessWarnings: [],
    };
  }

  const obj = parsed as Record<string, any>;

  if (obj.currency !== 'AED') {
    schemaErrors.push('currency must equal "AED".');
  }
  if (!Array.isArray(obj.applicableEntityCategories) || obj.applicableEntityCategories.length === 0) {
    schemaErrors.push('applicableEntityCategories must be a non-empty array of strings.');
  }

  if (!obj.vat || typeof obj.vat !== 'object' || Array.isArray(obj.vat)) {
    schemaErrors.push('Missing required "vat" object section.');
  } else {
    const v = obj.vat;
    if (typeof v.standardRate !== 'number' || v.standardRate < 0 || v.standardRate > 1) {
      schemaErrors.push('vat.standardRate must be a decimal number between 0 and 1 (e.g. 0.05 for 5%).');
    }
    if (typeof v.zeroRate !== 'number' || v.zeroRate < 0 || v.zeroRate > 1) {
      schemaErrors.push('vat.zeroRate must be a decimal number between 0 and 1.');
    }
    if (typeof v.mandatoryRegistrationThresholdAED !== 'number' || v.mandatoryRegistrationThresholdAED <= 0) {
      schemaErrors.push('vat.mandatoryRegistrationThresholdAED must be a positive number.');
    }
    if (typeof v.voluntaryRegistrationThresholdAED !== 'number' || v.voluntaryRegistrationThresholdAED <= 0) {
      schemaErrors.push('vat.voluntaryRegistrationThresholdAED must be a positive number.');
    }
    if (typeof v.deregistrationMandatoryThresholdAED !== 'number' || v.deregistrationMandatoryThresholdAED < 0) {
      schemaErrors.push('vat.deregistrationMandatoryThresholdAED must be a non-negative number.');
    }
    if (typeof v.deregistrationVoluntaryThresholdAED !== 'number' || v.deregistrationVoluntaryThresholdAED < 0) {
      schemaErrors.push('vat.deregistrationVoluntaryThresholdAED must be a non-negative number.');
    }
    if (!Number.isInteger(v.minMonthsBeforeVoluntaryDeregistration) || v.minMonthsBeforeVoluntaryDeregistration < 0) {
      schemaErrors.push('vat.minMonthsBeforeVoluntaryDeregistration must be a non-negative integer.');
    }
    if (!Number.isInteger(v.filingFrequencyDaysAfterPeriodEnd) || v.filingFrequencyDaysAfterPeriodEnd <= 0) {
      schemaErrors.push('vat.filingFrequencyDaysAfterPeriodEnd must be a positive integer.');
    }
    if (typeof v.filingRequirements !== 'string' || v.filingRequirements.trim().length < 5) {
      schemaErrors.push('vat.filingRequirements must describe statutory FTA filing rules.');
    }
    if (typeof v.trnPattern !== 'string' || v.trnPattern.trim().length < 3) {
      schemaErrors.push('vat.trnPattern must be a valid regular expression string.');
    } else {
      try {
        const rx = new RegExp(v.trnPattern);
        if (!rx.test('100123456789012')) {
          businessErrors.push(
            `vat.trnPattern ("${v.trnPattern}") does not match valid 15-digit UAE TRN "100123456789012" (avoid double-escaped backslashes like "\\\\d").`
          );
        }
      } catch (rxErr) {
        schemaErrors.push(`vat.trnPattern invalid regex: ${rxErr instanceof Error ? rxErr.message : 'Compile error'}`);
      }
    }

    if (!v.penalties || typeof v.penalties !== 'object') {
      schemaErrors.push('vat.penalties object is required.');
    } else {
      for (const pk of [
        'lateRegistrationAED',
        'lateFilingFirstAED',
        'lateFilingRepeatWithin24MonthsAED',
        'lateDeregistrationMonthlyAED',
        'lateDeregistrationMaxAED',
      ]) {
        if (typeof v.penalties[pk] !== 'number' || v.penalties[pk] < 0) {
          schemaErrors.push(`vat.penalties.${pk} must be a non-negative number.`);
        }
      }
    }

    if (
      typeof v.voluntaryRegistrationThresholdAED === 'number' &&
      typeof v.mandatoryRegistrationThresholdAED === 'number' &&
      v.voluntaryRegistrationThresholdAED >= v.mandatoryRegistrationThresholdAED
    ) {
      businessErrors.push('vat.voluntaryRegistrationThresholdAED must be less than vat.mandatoryRegistrationThresholdAED.');
    }
    if (
      typeof v.deregistrationMandatoryThresholdAED === 'number' &&
      typeof v.deregistrationVoluntaryThresholdAED === 'number' &&
      v.deregistrationMandatoryThresholdAED > v.deregistrationVoluntaryThresholdAED
    ) {
      businessErrors.push('vat.deregistrationMandatoryThresholdAED cannot exceed vat.deregistrationVoluntaryThresholdAED.');
    }
    if (typeof v.standardRate === 'number' && v.standardRate !== 0.05) {
      businessWarnings.push(
        `VAT standardRate (${(v.standardRate * 100).toFixed(2)}%) differs from current UAE 5% statutory rate — flag for legal review.`
      );
    }
  }

  if (!obj.corporateTax || typeof obj.corporateTax !== 'object' || Array.isArray(obj.corporateTax)) {
    schemaErrors.push('Missing required "corporateTax" object section.');
  } else {
    const ct = obj.corporateTax;
    if (typeof ct.standardRatePercent !== 'number' || ct.standardRatePercent < 0 || ct.standardRatePercent > 100) {
      schemaErrors.push('corporateTax.standardRatePercent must be between 0 and 100.');
    }
    if (typeof ct.zeroRateThresholdAED !== 'number' || ct.zeroRateThresholdAED < 0) {
      schemaErrors.push('corporateTax.zeroRateThresholdAED must be a non-negative number.');
    }
    if (typeof ct.smallBusinessReliefRevenueThresholdAED !== 'number' || ct.smallBusinessReliefRevenueThresholdAED < 0) {
      schemaErrors.push('corporateTax.smallBusinessReliefRevenueThresholdAED must be a non-negative number.');
    }
    if (
      typeof ct.smallBusinessReliefEligibleUntil !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(ct.smallBusinessReliefEligibleUntil)
    ) {
      schemaErrors.push('corporateTax.smallBusinessReliefEligibleUntil must use YYYY-MM-DD format.');
    }
    if (
      typeof ct.entertainmentDeductiblePercent !== 'number' ||
      ct.entertainmentDeductiblePercent < 0 ||
      ct.entertainmentDeductiblePercent > 100
    ) {
      schemaErrors.push('corporateTax.entertainmentDeductiblePercent must be between 0 and 100.');
    }
    if (!Number.isInteger(ct.filingDeadlineMonthsAfterPeriodEnd) || ct.filingDeadlineMonthsAfterPeriodEnd <= 0) {
      schemaErrors.push('corporateTax.filingDeadlineMonthsAfterPeriodEnd must be a positive integer.');
    }
    if (typeof ct.filingRequirements !== 'string' || ct.filingRequirements.trim().length < 5) {
      schemaErrors.push('corporateTax.filingRequirements must describe statutory CT filing deadlines.');
    }
    if (!Array.isArray(ct.nonDeductibleCategories) || ct.nonDeductibleCategories.length === 0) {
      schemaErrors.push('corporateTax.nonDeductibleCategories must be a non-empty array.');
    }
    if (!ct.penalties || typeof ct.penalties !== 'object') {
      schemaErrors.push('corporateTax.penalties object is required.');
    } else {
      for (const pk of [
        'lateRegistrationAED',
        'lateFilingMonthlyFirst12MonthsAED',
        'lateFilingMonthlyFromMonth13AED',
        'latePaymentAnnualPercent',
      ]) {
        if (typeof ct.penalties[pk] !== 'number' || ct.penalties[pk] < 0) {
          schemaErrors.push(`corporateTax.penalties.${pk} must be a non-negative number.`);
        }
      }
    }

    if (typeof ct.standardRatePercent === 'number' && ct.standardRatePercent !== 9) {
      businessWarnings.push(
        `Corporate Tax standardRatePercent (${ct.standardRatePercent}%) differs from current UAE 9% statutory rate — flag for legal review.`
      );
    }
  }

  return {
    syntaxValid: true,
    schemaValid: schemaErrors.length === 0,
    businessValid: businessErrors.length === 0,
    schemaErrors,
    businessErrors,
    businessWarnings,
    parsedObject: obj,
  };
}

interface TaxRuleJsonEditorProps {
  selectedVersionLabel: string;
  selectedStatus: string;
  isLockedHistorical: boolean;
  value: string;
  savedValue: string;
  onChange: (nextValue: string) => void;
  onValidateServer: () => void;
  onSaveDraftClick: () => void;
  saving?: boolean;
  validatingServer?: boolean;
  serverWarnings?: string[];
  serverErrors?: string[];
}

export const TaxRuleJsonEditor: React.FC<TaxRuleJsonEditorProps> = ({
  selectedVersionLabel,
  selectedStatus,
  isLockedHistorical,
  value,
  savedValue,
  onChange,
  onValidateServer,
  onSaveDraftClick,
  saving = false,
  validatingServer = false,
  serverWarnings = [],
  serverErrors = [],
}) => {
  const [darkTheme, setDarkTheme] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionNotice, setActionNotice] = useState('');

  const report = useMemo(() => inspectJsonSyntaxAndRules(value), [value]);
  const allWarnings = Array.from(new Set([...report.businessWarnings, ...serverWarnings]));
  const allErrors = Array.from(new Set([...report.schemaErrors, ...report.businessErrors, ...serverErrors]));
  const canSave = report.syntaxValid && report.schemaValid && report.businessValid && !saving;

  const customRuleLinter = useMemo(
    () =>
      linter((view): Diagnostic[] => {
        const currentText = view.state.doc.toString();
        const check = inspectJsonSyntaxAndRules(currentText);
        if (!check.syntaxValid && check.syntaxError) {
          const lineNum = Math.min(check.syntaxError.line, view.state.doc.lines);
          const lineObj = view.state.doc.line(lineNum);
          const pos = Math.min(lineObj.from + Math.max(0, check.syntaxError.column - 1), lineObj.to);
          return [
            {
              from: pos,
              to: Math.min(pos + 1, view.state.doc.length),
              severity: 'error',
              message: `Line ${check.syntaxError.line}, Col ${check.syntaxError.column}: ${check.syntaxError.message}`,
            },
          ];
        }
        return [];
      }),
    []
  );

  const extensions = useMemo(() => {
    const lightThemeExt = EditorView.theme({
      '&': {
        backgroundColor: '#ffffff',
        color: '#0f172a',
        fontSize: '12px',
      },
      '.cm-gutters': {
        backgroundColor: '#f8fafc',
        color: '#64748b',
        borderRight: '1px solid #e2e8f0',
      },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      },
    });
    const darkSizeExt = EditorView.theme({
      '&': { fontSize: '12px' },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      },
    });
    return [json(), lintGutter(), linter(jsonParseLinter()), customRuleLinter, darkTheme ? oneDark : lightThemeExt, darkSizeExt];
  }, [customRuleLinter, darkTheme]);

  const handleFormat = () => {
    if (!report.syntaxValid) {
      setActionNotice('Fix JSON syntax errors before formatting.');
      return;
    }
    try {
      // JSON.parse + JSON.stringify(_, null, 2) preserves exact values & escapes cleanly
      const parsed = JSON.parse(value);
      onChange(JSON.stringify(parsed, null, 2));
      setActionNotice('Formatted JSON cleanly (2-space indentation, original values preserved).');
    } catch {
      setActionNotice('Unable to format invalid JSON.');
    }
  };

  const handleMinify = () => {
    if (!report.syntaxValid) {
      setActionNotice('Fix JSON syntax errors before minifying.');
      return;
    }
    try {
      const parsed = JSON.parse(value);
      onChange(JSON.stringify(parsed));
      setActionNotice('Minified JSON payload.');
    } catch {
      setActionNotice('Unable to minify invalid JSON.');
    }
  };

  const handleReset = () => {
    onChange(savedValue);
    setActionNotice('Reset editor content to saved database version.');
  };

  const handleCopy = async () => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopied(true);
      setActionNotice('JSON payload copied to clipboard.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setActionNotice('Clipboard copy unavailable in this browser context.');
    }
  };

  const wrapperClass = expanded
    ? 'fixed inset-0 z-50 bg-slate-900/75 p-4 sm:p-8 flex items-center justify-center'
    : 'space-y-3';

  const cardClass = expanded
    ? 'w-full max-w-6xl bg-white rounded-xl border border-slate-300 shadow-2xl p-5 flex flex-col max-h-[92vh] space-y-3 overflow-y-auto'
    : 'space-y-3';

  return (
    <div className={wrapperClass}>
      <div className={cardClass}>
        {/* Header Row with clean separation between title & validation status */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-2 border-b border-slate-200">
          <div className="flex items-center gap-2 flex-wrap">
            <FileCode2 className="w-4 h-4 text-teal-600 shrink-0" />
            <h3 className="text-xs sm:text-sm font-bold text-navy-900">
              Rule Payload Editor ({selectedVersionLabel})
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 capitalize">
              {selectedStatus.replace(/_/g, ' ')}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {report.syntaxValid ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-teal-50 text-teal-700 border border-teal-200">
                <CheckCircle2 className="w-3 h-3" /> Valid JSON
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                <XCircle className="w-3 h-3" /> Invalid JSON
                {report.syntaxError ? ` (Ln ${report.syntaxError.line}, Col ${report.syntaxError.column})` : ''}
              </span>
            )}

            {report.syntaxValid && (
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  report.schemaValid && report.businessValid && serverErrors.length === 0
                    ? allWarnings.length > 0
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-teal-50 text-teal-700 border-teal-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}
              >
                {allErrors.length > 0
                  ? `${allErrors.length} Rule Error(s)`
                  : allWarnings.length > 0
                  ? `${allWarnings.length} Review Flag(s)`
                  : 'Schema & Rules Verified'}
              </span>
            )}
          </div>
        </div>

        {/* Editor Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg p-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleFormat}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-xs font-medium text-navy-900"
            >
              <Wand2 className="w-3 h-3 text-teal-600" />
              Format JSON
            </button>
            <button
              type="button"
              onClick={handleMinify}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-xs font-medium text-slate-700"
            >
              Minify JSON
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-xs font-medium text-slate-700"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-xs font-medium text-slate-700"
            >
              {copied ? <Check className="w-3 h-3 text-teal-600" /> : <Copy className="w-3 h-3" />}
              {copied ? 'Copied' : 'Copy JSON'}
            </button>
            <button
              type="button"
              onClick={onValidateServer}
              disabled={validatingServer}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-navy-900"
            >
              <CheckCircle2 className="w-3 h-3 text-teal-600" />
              {validatingServer ? 'Validating...' : 'Validate JSON'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDarkTheme((d) => !d)}
              aria-label="Toggle editor theme"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-xs font-medium text-slate-700"
            >
              {darkTheme ? <Sun className="w-3 h-3 text-amber-500" /> : <Moon className="w-3 h-3 text-navy-700" />}
              {darkTheme ? 'Light' : 'Dark'}
            </button>
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-xs font-medium text-slate-700"
            >
              {expanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              {expanded ? 'Collapse' : 'Expand'}
            </button>
            <button
              type="button"
              onClick={onSaveDraftClick}
              disabled={!canSave}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-navy-900 hover:bg-navy-800 disabled:opacity-50 text-white text-xs font-semibold"
            >
              <Save className="w-3 h-3 text-teal-300" />
              {saving ? 'Saving...' : isLockedHistorical ? 'Save as New Draft' : 'Save Draft'}
            </button>
          </div>
        </div>

        {isLockedHistorical && (
          <div className="px-3 py-2 rounded-lg bg-navy-50 border border-navy-200 text-xs text-navy-900">
            <strong>Historical Version Protection:</strong> Editing this payload preserves {selectedVersionLabel} intact — clicking{' '}
            <strong>Save as New Draft</strong> will preview your diff and create a brand-new unactivated draft version.
          </div>
        )}

        {/* CodeMirror 6 JSON Editor */}
        <div
          className={`rounded-lg border overflow-hidden ${
            !report.syntaxValid || allErrors.length > 0 ? 'border-rose-400' : 'border-slate-300'
          }`}
          data-testid="tax-rule-codemirror-container"
        >
          <CodeMirror
            value={value}
            height={expanded ? '56vh' : '380px'}
            extensions={extensions}
            theme={darkTheme ? oneDark : 'light'}
            onChange={(val) => onChange(val)}
            basicSetup={{
              lineNumbers: true,
              foldGutter: true,
              highlightActiveLineGutter: true,
              indentOnInput: true,
              bracketMatching: true,
              autocompletion: true,
            }}
          />
        </div>

        {/* Detailed Validation Feedback */}
        {actionNotice && (
          <p className="text-[11px] text-slate-600">{actionNotice}</p>
        )}

        {!report.syntaxValid && report.syntaxError && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
            <strong>
              JSON Syntax Error at Line {report.syntaxError.line}, Column {report.syntaxError.column}:
            </strong>{' '}
            {report.syntaxError.message}
          </div>
        )}

        {report.syntaxValid && allErrors.length > 0 && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1">
            <strong className="block">Schema & Business Rule Validation Errors (Save Blocked):</strong>
            <ul className="list-disc list-inside space-y-0.5">
              {allErrors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>
        )}

        {allWarnings.length > 0 && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
            <strong className="flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" /> Regulatory Review Flags (Statutory Baseline Deviation):
            </strong>
            <ul className="list-disc list-inside space-y-0.5">
              {allWarnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};
