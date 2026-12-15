/**
 * QuadTube エントリポイント（フェーズ1〜4 完全統合）
 * - 基本4画面再生・音声制御・プリセット・レイアウト・1画面拡大
 * - ライブ自動最新化＆フリーズ自動復旧（QuadMonitor）
 * - 長時間運用・タブレット快適機能（QuadTabletManager）
 */

import { loadState } from './storage.js';
import { QuadPlayerManager } from './player.js';
import { QuadMonitor } from './monitor.js';
import { QuadTabletManager } from './tablet.js';
import { QuadUI } from './ui.js';

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .catch((err) => {
        console.warn('[QuadTube] Service Worker の登録をスキップしました:', err);
      });
  });
}

function bootstrap() {
  const state = loadState();
  let ui = null;
  let monitor = null;
  let tablet = null;

  const playerManager = new QuadPlayerManager({
    getSlotConfig: (slotId) => state.slots[slotId],
    onSlotStatusChange: (slotId) => {
      if (ui) {
        ui.renderSlot(slotId);
        ui.renderAllAudioUI();
        ui.renderSlotMonitor(slotId);
      }
    },
    onAutoplayAudioBlockChange: (blocked) => {
      if (ui) {
        ui.setAutoplayBannerVisible(blocked);
        ui.renderAllAudioUI();
      }
    },
    onSlotError: (slotId, errorCode, errorMessage) => {
      if (monitor) {
        monitor.handlePlayerError(slotId, errorCode, errorMessage);
      }
    },
    onSlotEnded: (slotId) => {
      if (monitor) {
        monitor.handleSlotEnded(slotId);
      }
    }
  });

  monitor = new QuadMonitor({
    state,
    playerManager,
    onSlotMonitorUpdate: (slotId) => {
      if (ui) {
        ui.renderSlotMonitor(slotId);
      }
    },
    onNotify: (message, options) => {
      if (ui) {
        ui.showToast(message, options);
      }
    },
    onNetworkStatusChange: (netStatus) => {
      if (ui) {
        ui.renderNetworkStatus(netStatus);
      }
    },
    onLiveStarted: (slotId) => {
      if (ui) {
        ui.handleStandbyLiveStarted(slotId);
      }
    },
    onApiSearchNeeded: (slotId, reason) => {
      if (ui) {
        ui.runApiLiveSearchForSlot(slotId, {
          reason,
          bypassCache: reason === 'ended' || reason === 'error'
        });
      }
    }
  });

  tablet = new QuadTabletManager({
    state,
    playerManager,
    isInteractionSuspended: () => (ui ? ui.isModalOpen() : false),
    onStateChange: (status) => {
      if (ui) {
        ui.renderTabletUI(status);
      }
    },
    onNotify: (message, options) => {
      if (ui) {
        ui.showToast(message, options);
      }
    },
    onSleepTimerExpired: () => {
      if (ui) {
        ui.handleSleepTimerExpiredUI();
      }
    }
  });

  ui = new QuadUI({ state, playerManager, monitor, tablet });
  playerManager.attachMountElements(ui.getMountElements());
  ui.init();

  // localStorage に保存されていた各枠の動画・チャンネル・自動追っかけモードを復元再生
  state.slots.forEach((slot, slotId) => {
    if (slot.mode === 'api_search' && slot.channelId) {
      // プロジェクト起動時：同一チャンネルは最低30分キャッシュを利用してクォータを保護
      ui.runApiLiveSearchForSlot(slotId, { reason: 'startup', bypassCache: false });
    } else if (slot.mode === 'channel_live' && slot.channelId) {
      slot.sourceType = 'channel';
      slot.sourceId = slot.channelId;
      playerManager.loadSlotSource(slotId, 'channel', slot.channelId);
    } else if (slot.sourceType && slot.sourceId) {
      playerManager.loadSlotSource(slotId, slot.sourceType, slot.sourceId);
    }
  });

  // ライブ監視・フリーズ自動復旧・タブレット快適機能を開始
  monitor.start();
  tablet.init();

  // コンソール・自動テスト向けの軽量検証インターフェースを公開
  window.__quadtube = {
    simulateAd: (slotId, override) => monitor.simulateAdForTest(slotId, override),
    clearAdSimulation: (slotId) => monitor.clearAdSimulationForTest(slotId),
    advanceAdClock: (slotId, deltaMs) => monitor.advanceAdClockForTest(slotId, deltaMs),
    simulateNetworkOffline: () => monitor.simulateNetworkOfflineForTest(),
    simulateNetworkOnline: (options) => monitor.simulateNetworkOnlineForTest(options),
    simulateStandbyLiveStart: (slotId) => monitor.simulateStandbyLiveStartForTest(slotId),
    triggerStandbyCheckNow: (slotId) => monitor.triggerStandbyCheckNowForTest(slotId),
    simulateStreamEnded: (slotId) => monitor.simulateStreamEndedForTest(slotId),
    getSlotStatus: (slotId) => ({
      config: state.slots[slotId],
      player: playerManager.getEntryStatus(slotId),
      monitor: monitor.getSlotMonitorInfo(slotId)
    }),
    getAdGuardConfig: () => ({ ...state.adGuard })
  };

  registerServiceWorker();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
