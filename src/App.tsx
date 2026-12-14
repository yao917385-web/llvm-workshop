/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { TopNav } from './components/TopNav';
import { PipelineExplorer } from './components/PipelineExplorer';
import { PassesAndHooks } from './components/PassesAndHooks';
import { OnlineDebugger } from './components/OnlineDebugger';
import { NewTargetGuide } from './components/NewTargetGuide';
import { PhaseCapabilities } from './components/PhaseCapabilities';
import { NavSection, TargetTrack } from './types/llvm';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('pipeline');
  const [track, setTrack] = useState<TargetTrack>('cpu');
  const [debuggerPassHint, setDebuggerPassHint] = useState<string | null>(null);

  const handleNavigate = (section: NavSection) => {
    setActiveSection(section);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleTryPassInDebugger = (passId: string) => {
    setDebuggerPassHint(passId);
    handleNavigate('debugger');
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopNav activeSection={activeSection} onNavigate={handleNavigate} />

      <main className="flex-1">
        {activeSection === 'pipeline' && (
          <PipelineExplorer
            track={track}
            onTrackChange={setTrack}
            onNavigate={handleNavigate}
          />
        )}

        {activeSection === 'passes' && (
          <PassesAndHooks
            track={track}
            onTrackChange={setTrack}
            onTryInDebugger={handleTryPassInDebugger}
          />
        )}

        {activeSection === 'debugger' && (
          <OnlineDebugger
            track={track}
            onTrackChange={setTrack}
            highlightedPassId={debuggerPassHint}
          />
        )}

        {activeSection === 'target-guide' && <NewTargetGuide />}

        {activeSection === 'capabilities' && <PhaseCapabilities />}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col sm:flex-row items-center justify-between gap-4 px-6 py-5 text-xs text-slate-500">
          <span>LLVM 架构工坊 · 编译器前中后端架构与实战学习平台</span>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => handleNavigate('pipeline')}
              className="hover:text-slate-900 transition-colors"
            >
              全景路线
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('passes')}
              className="hover:text-slate-900 transition-colors"
            >
              Pass 与接口
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('debugger')}
              className="hover:text-slate-900 transition-colors"
            >
              在线调试台
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('target-guide')}
              className="hover:text-slate-900 transition-colors"
            >
              添加 Target
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('capabilities')}
              className="hover:text-slate-900 transition-colors"
            >
              阶段能力
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
