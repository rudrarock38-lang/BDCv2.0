import React from 'react';
import { ShieldAlert, RotateCcw, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeTitle?: string;
  onReset?: () => void;
  fullScreen?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Unhandled application error:', error, info);
  }

  private handleSoftRecover = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  private handleResetSessionAndReload = () => {
    try {
      localStorage.removeItem('pariksha_cbt_auth_user');
      localStorage.removeItem('pariksha_cbt_auth_token');
    } catch {
      // ignore storage access issues
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      let friendly = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage);
        if (parsed?.error) {
          friendly = `Database Access Notice: ${parsed.error}`;
        }
      } catch {
        // non-JSON error message
      }

      const isScoped = Boolean(this.props.scopeTitle || this.props.onReset) && !this.props.fullScreen;

      return (
        <div
          className={`${
            isScoped ? 'min-h-[60vh]' : 'min-h-dvh'
          } bg-[#F1F5F9] flex items-center justify-center p-4`}
        >
          <div className="max-w-md w-full bg-white rounded-2xl border border-rose-200 shadow-lg p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                {this.props.scopeTitle ? `${this.props.scopeTitle} — Recovery` : 'Portal Recovery Mode'}
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                A display error occurred in this section. You can recover cleanly without losing your portal session.
              </p>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-200 break-words">
              {friendly}
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={this.handleSoftRecover}
                className="w-full min-h-[44px] py-2.5 px-4 bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition flex items-center justify-center space-x-2 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                <span>{this.props.onReset ? 'Recover & Return to Dashboard' : 'Try Again'}</span>
              </button>
              <button
                type="button"
                onClick={this.handleResetSessionAndReload}
                className="w-full min-h-[44px] py-2 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition flex items-center justify-center space-x-2 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reset Session &amp; Reload Portal</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
