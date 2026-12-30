import React from 'react';
import { useAuth } from '../../context/AuthContext';
import { Shield, GraduationCap, LogOut, User, ChevronDown } from 'lucide-react';

interface NavbarProps {
  activePanel?: 'student' | 'admin';
  isExamInProgress?: boolean;
  onOpenStudentProfile?: () => void;
  isProfileActive?: boolean;
  onLogoClick?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activePanel = 'student',
  isExamInProgress,
  onOpenStudentProfile,
  isProfileActive,
  onLogoClick
}) => {
  const { user, logout } = useAuth();

  if (isExamInProgress) {
    return null;
  }

  const isAdminConsoleActive = user?.role === 'admin' && activePanel === 'admin';

  return (
    <header className="sticky top-0 z-[45] bg-white/95 backdrop-blur-md border-b border-blue-200/80 shadow-[0_2px_12px_-8px_rgba(29,78,216,0.18)]">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 sm:gap-8 h-14 sm:h-16">
          {/* Zone 1: Clean Brand Mark */}
          <button
            type="button"
            onClick={onLogoClick}
            className={`flex items-center gap-2 sm:gap-3 min-w-0 text-left ${
              onLogoClick ? 'cursor-pointer group' : 'cursor-default'
            }`}
          >
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-br from-blue-600 to-[#0E2F82] text-white flex items-center justify-center font-display font-extrabold text-xs sm:text-sm tracking-tight shrink-0 shadow-xs shadow-blue-700/25 group-hover:from-blue-700 group-hover:to-[#0A2262] transition-all">
              BDC
            </div>
            <span className="font-display font-bold text-[13px] xs:text-sm sm:text-base text-slate-900 tracking-tight truncate">
              Begusarai Digital Center
            </span>
          </button>

          {/* Zone 2: Clean Contextual Workspace Indicator */}
          <div className="hidden md:flex items-center gap-2 text-xs font-medium text-blue-500/80 whitespace-nowrap shrink-0">
            <span className="text-blue-300">/</span>
            <span className="text-blue-900 font-semibold">
              {isAdminConsoleActive
                ? 'Administrator Console'
                : isProfileActive
                ? 'Candidate Profile & Admit Card'
                : user
                ? 'Student Assessment Terminal'
                : 'Examination Portal'}
            </span>
          </div>

          {/* Zone 3: User Profile & Action */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {isAdminConsoleActive ? (
              <div className="flex items-center gap-2.5">
                <div className="hidden sm:flex items-center gap-2.5 pr-1">
                  <div className="w-8 h-8 rounded-lg bg-[#0E2F82] text-white flex items-center justify-center shrink-0">
                    <Shield className="w-4 h-4 text-sky-300" />
                  </div>
                  <div className="flex flex-col items-end leading-tight">
                    <span className="text-xs font-bold text-slate-900 whitespace-nowrap">
                      {user?.name}
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono whitespace-nowrap">
                      {user?.email}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={logout}
                  className="min-h-[44px] min-w-[44px] px-2.5 sm:px-3 text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded-xl transition-colors border border-slate-200 hover:border-rose-200 flex items-center justify-center gap-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                  title="Sign Out from Admin Console"
                >
                  <LogOut className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </div>
            ) : user ? (
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={onOpenStudentProfile}
                  className={`flex items-center gap-1.5 sm:gap-2.5 px-2 sm:px-3.5 py-1.5 min-h-[44px] rounded-xl border transition-all cursor-pointer group ${
                    isProfileActive
                      ? 'bg-gradient-to-r from-[#10348F] to-blue-600 text-white border-blue-700 shadow-sm shadow-blue-700/25'
                      : 'bg-blue-50/85 hover:bg-blue-100/80 border-blue-200 hover:border-blue-400 text-blue-950'
                  }`}
                  title="Open Candidate Profile & Official E-Admit Card"
                >
                  <div
                    className={`w-7 h-7 rounded-lg font-bold text-xs flex items-center justify-center shrink-0 transition ${
                      isProfileActive
                        ? 'bg-white/20 text-white border border-white/25'
                        : 'bg-blue-600 group-hover:bg-blue-700 text-white shadow-2xs'
                    }`}
                  >
                    <User className="w-3.5 h-3.5" />
                  </div>
                  <div className="flex flex-col items-start leading-tight text-left max-w-[78px] xs:max-w-[106px] sm:max-w-[164px]">
                    <span className="text-xs font-bold truncate w-full">{user.name}</span>
                    <span
                      className={`hidden xs:block text-[10px] font-mono truncate w-full ${
                        isProfileActive ? 'text-blue-100' : 'text-blue-700/85'
                      }`}
                    >
                      {user.roll_number || user.email}
                    </span>
                  </div>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition shrink-0 ${
                      isProfileActive ? 'text-blue-100' : 'text-blue-500 group-hover:text-blue-700'
                    }`}
                  />
                </button>

                <button
                  type="button"
                  onClick={logout}
                  className="min-h-[44px] min-w-[44px] px-2.5 flex items-center justify-center text-blue-700/80 hover:text-rose-700 hover:bg-rose-50 bg-blue-50/60 rounded-xl transition-colors border border-blue-200 hover:border-rose-200 cursor-pointer shrink-0"
                  title="Sign Out"
                >
                  <LogOut className="w-4 h-4 shrink-0" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-semibold text-blue-900 px-2 sm:px-2.5 py-1.5 whitespace-nowrap shrink-0">
                <GraduationCap className="w-4 h-4 text-blue-600 shrink-0" />
                <span className="hidden xs:inline">Candidate Terminal</span>
                <span className="xs:hidden">Terminal</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
