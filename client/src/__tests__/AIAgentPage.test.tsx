import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AIAgentPage } from '../pages/AIAgentPage';
import { api } from '../services/api';

vi.mock('../hooks/useCompanies', () => ({
  useCompanies: () => ({
    companies: [{ _id: 'comp-1', name: 'Al Noor Advisory LLC', trn: '100123456789012', tradeLicenseNumber: 'TL-101' }],
    loading: false,
    refresh: vi.fn(),
  }),
}));

describe('AIAgentPage File Upload & Send Workflow', () => {
  it('supports attaching multiple files, removing a file, and sending files-only without text', async () => {
    const getSpy = vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url === '/ai/status') {
        return {
          data: {
            aiStatus: { provider: 'openai', configured: false, model: 'gpt-4o-mini', requiredEnvVar: 'OPENAI_API_KEY', message: 'AI not configured' },
          },
        } as any;
      }
      return { data: { actions: [] } } as any;
    });

    const postSpy = vi.spyOn(api, 'post').mockResolvedValue({
      data: {
        conversationId: 'conv-1',
        aiActionId: 'act-1',
        detectedModule: { module: 'data-entry', route: '/modules/data-entry', label: 'Data Entry' },
        executionMode: 'deterministic_fallback',
        assistantResponse: 'Document processing completed.',
        timeline: [{ step: 1, module: 'data-entry', label: 'Data Entry', status: 'completed', detail: 'Saved company record.' }],
        generatedDocuments: [{ id: 'doc-1', title: 'Verification Report', category: 'verification_report', module: 'data-verification' }],
        approvalsCreated: [],
      },
    } as any);

    render(
      <MemoryRouter>
        <AIAgentPage />
      </MemoryRouter>
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const f1 = new File(['hello'], 'license.pdf', { type: 'application/pdf' });
    const f2 = new File(['date,amount\n2026-01-01,100'], 'statement.csv', { type: 'text/csv' });

    fireEvent.change(fileInput, { target: { files: [f1, f2] } });

    expect(screen.getByText('license.pdf')).toBeInTheDocument();
    expect(screen.getByText('statement.csv')).toBeInTheDocument();

    // Remove one attachment before sending
    fireEvent.click(screen.getByLabelText('Remove statement.csv'));
    expect(screen.queryByText('statement.csv')).not.toBeInTheDocument();
    expect(screen.getByText('license.pdf')).toBeInTheDocument();

    // Click Send with file only (empty text box)
    const sendBtn = screen.getByRole('button', { name: /send/i });
    expect(sendBtn).not.toBeDisabled();
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/ai/command-with-file',
        expect.any(FormData),
        expect.objectContaining({ onUploadProgress: expect.any(Function) })
      );
    });

    expect(await screen.findByText('Document processing completed.')).toBeInTheDocument();
    expect(screen.getByText('Verification Report')).toBeInTheDocument();

    getSpy.mockRestore();
    postSpy.mockRestore();
  });
});
