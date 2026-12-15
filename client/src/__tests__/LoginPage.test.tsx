import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { LoginPage } from '../pages/LoginPage';

describe('LoginPage', () => {
  it('renders UAE AI Accounts Department Agent login screen', () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </AuthProvider>
    );
    expect(screen.getByText('UAE AI Accounts Department Agent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in to admin workspace/i })).toBeInTheDocument();
  });
});
