import { Check, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  applyAnalyticsConsent,
  PRIVACY_SETTINGS_EVENT,
  analyticsAllowedByChoice,
  CONSENT_STORAGE_KEY,
  saveConsentPreferences,
} from '../lib/privacy'

type ConsentView = 'closed' | 'preferences'

export function PrivacyControls() {
  const [view, setView] = useState<ConsentView>('closed')
  const [analytics, setAnalytics] = useState(analyticsAllowedByChoice)

  useEffect(() => {
    const sync = () => {
      const allowed = analyticsAllowedByChoice()
      setAnalytics(allowed)
      void applyAnalyticsConsent(allowed)
    }
    const storageChanged = (event: StorageEvent) => {
      if (event.key === CONSENT_STORAGE_KEY || event.key === null) sync()
    }
    const cookieChanged = () => {
      if (!analyticsAllowedByChoice()) sync()
    }
    const open = () => {
      setAnalytics(analyticsAllowedByChoice())
      setView('preferences')
    }
    sync()
    window.addEventListener(PRIVACY_SETTINGS_EVENT, open)
    window.addEventListener('storage', storageChanged)
    window.addEventListener('pageshow', sync)
    window.addEventListener('focus', cookieChanged)
    window.cookieStore?.addEventListener('change', cookieChanged)
    return () => {
      window.removeEventListener(PRIVACY_SETTINGS_EVENT, open)
      window.removeEventListener('storage', storageChanged)
      window.removeEventListener('pageshow', sync)
      window.removeEventListener('focus', cookieChanged)
      window.cookieStore?.removeEventListener('change', cookieChanged)
    }
  }, [])

  function choose(nextAnalytics: boolean) {
    saveConsentPreferences(nextAnalytics)
    void applyAnalyticsConsent(nextAnalytics)
    setAnalytics(analyticsAllowedByChoice())
    setView('closed')
  }

  if (view === 'closed') return null


  return (
    <div className="consent-scrim" role="presentation">
      <section className="consent-dialog" role="dialog" aria-modal="true" aria-labelledby="privacy-settings-title">
        <header>
          <div>
            <span className="eyebrow">Privacy controls</span>
            <h2 id="privacy-settings-title">Choose what this site may store.</h2>
          </div>
          <button className="icon-button compact" type="button" title="Close privacy settings" onClick={() => setView('closed')}><X size={15} /></button>
        </header>

        <div className="consent-option always-on">
          <span className="consent-option-mark"><Check size={16} /></span>
          <span>
            <strong>Necessary browser storage</strong>
            <small>Always on. Saves profiles, threads, encrypted-key records, and this privacy choice on your device.</small>
          </span>
        </div>

        <label className="consent-option">
          <input type="checkbox" checked={analytics} onChange={(event) => setAnalytics(event.target.checked)} />
          <span>
            <strong>Google Analytics and first-use counts</strong>
            <small>Optional page views and first-use counts. Only this site receives first-use counts. Advertising storage, signals, and personalization stay disabled.</small>
          </span>
        </label>

        <p className="consent-detail">Page-view analytics starts automatically. You can return here from the sidebar or any legal page and turn it off at any time.</p>
        <div className="consent-dialog-actions">
          <button className="button secondary" type="button" onClick={() => choose(false)}>Use necessary only</button>
          <button className="button primary" type="button" onClick={() => choose(analytics)}>Save choices</button>
        </div>
      </section>
    </div>
  )
}
