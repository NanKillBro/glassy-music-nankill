const WINDOW_CHROME_CSS = String.raw`
                  :root, html {
                    background: transparent !important;
                    background-color: transparent !important;
                    width: 100% !important;
                    min-width: 100% !important;
                    max-width: 100% !important;
                    overflow: hidden !important;
                  }
                  
                  body {
                    background: transparent !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    overflow: hidden !important;
                    height: 100vh !important;
                  }

                  #glassy-wrapper {
                    position: fixed;
                    inset: 0;
                    background: radial-gradient(circle at top left, rgba(30, 30, 40, 0.85), rgba(15, 15, 18, 0.95));
                    backdrop-filter: blur(40px) saturate(180%);
                    -webkit-backdrop-filter: blur(40px) saturate(180%);
                    border-radius: 16px;
                    border: 1px solid rgba(255, 255, 255, 0.12);
                    overflow: hidden;
                    display: flex;
                    flex-direction: column;
                    box-shadow: 0 25px 60px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.15);
                    clip-path: inset(0 round 16px);
                    -webkit-app-region: no-drag;
                    z-index: 1;
                    animation: glassyAppear 0.65s cubic-bezier(0.22, 1, 0.36, 1) forwards;
                  }

                  #glassy-wrapper.closing {
                    animation: glassyDisappear 0.4s cubic-bezier(0.32, 0, 0.67, 0) forwards !important;
                    pointer-events: none;
                  }

                  #glassy-wrapper::before {
                    content: "";
                    position: absolute;
                    top: -15%;
                    left: -15%;
                    width: 70%;
                    height: 70%;
                    background: radial-gradient(circle, rgba(123, 97, 255, 0.18) 0%, rgba(123, 97, 255, 0) 70%);
                    z-index: -1;
                    pointer-events: none;
                    -webkit-app-region: no-drag !important;
                    filter: blur(40px);
                  }

                  #glassy-wrapper::after {
                    content: "";
                    position: absolute;
                    bottom: -15%;
                    right: -15%;
                    width: 70%;
                    height: 70%;
                    background: radial-gradient(circle, rgba(0, 242, 254, 0.12) 0%, rgba(0, 242, 254, 0) 70%);
                    z-index: -1;
                    pointer-events: none;
                    -webkit-app-region: no-drag !important;
                    filter: blur(40px);
                  }

                  @keyframes glassyGlowPulse {
                    0% {
                      opacity: 0.7;
                      transform: scale(0.95) translate(0, 0);
                    }
                    100% {
                      opacity: 1;
                      transform: scale(1.05) translate(5%, 5%);
                    }
                  }

                  @keyframes glassyAppear {
                    0% {
                      opacity: 0;
                      transform: scale(0.85) translateY(40px);
                      filter: blur(15px);
                    }
                    100% {
                      opacity: 1;
                      transform: scale(1) translateY(0);
                      filter: blur(0px);
                    }
                  }

                  @keyframes glassyDisappear {
                    0% {
                      opacity: 1;
                      transform: scale(1) translateY(0);
                      filter: blur(0px);
                    }
                    40% { opacity: 0.8; }
                    100% {
                      opacity: 0;
                      transform: scale(0.9) translateY(25px);
                      filter: blur(12px);
                    }
                  }

                  /* Ensure the original nav doesn't capture drag */
                  nav, nav * {
                    -webkit-app-region: no-drag !important;
                  }

                  #glassy-titlebar {
                    height: 42px;
                    min-height: 42px;
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    padding: 0 16px;
                    -webkit-app-region: drag !important;
                    user-select: none;
                    z-index: 10002 !important;
                    position: relative;
                  }

                  #glassy-titlebar-label {
                    font-family: 'Segoe UI', sans-serif;
                    font-size: 13px;
                    font-weight: 600;
                    color: rgba(255,255,255,0.85);
                    letter-spacing: 0.3px;
                  }

                  #glassy-close-btn {
                    -webkit-app-region: no-drag !important;
                    width: 30px;
                    height: 30px;
                    background: rgba(255, 255, 255, 0.1);
                    border-radius: 50%;
                    display: flex;
                    justify-content: center;
                    align-items: center;
                    cursor: pointer;
                    transition: all 0.3s;
                    border: 1px solid rgba(255, 255, 255, 0.2);
                    backdrop-filter: blur(10px);
                  }

                  #glassy-close-btn:hover {
                    background: rgba(255, 80, 80, 0.8);
                    transform: scale(1.1);
                  }

                  #glassy-close-btn svg {
                    width: 13px;
                    height: 13px;
                    fill: #fff;
                  }

`;

const OPTIONS_CSS = String.raw`
                  /* --- Options page (bl-dev) ---
                     Theme the extension's design tokens instead of its markup, so
                     upstream component changes do not need matching overrides here. */

                  /* The page portals modals, menus, toasts and tooltips to <body>.
                     Keep the window frame below them instead of at 999999. */
                  #glassy-wrapper {
                    z-index: 1;
                    --accent: #23d5ab;
                    --switch-on: #23a6d5;
                    --switch-mid: rgba(35, 166, 213, 0.45);
                    --card-bg: rgba(255, 255, 255, 0.055);
                    --card-surface: rgba(30, 31, 34, 0.94);
                    --menu-bg: #1e1f22;
                    --toast-bg: #1e1f22;
                    --field-bg: rgba(0, 0, 0, 0.22);
                    --pane-bg: rgba(0, 0, 0, 0.18);
                  }

                  * {
                    box-sizing: border-box;
                  }

                  ::-webkit-scrollbar {
                    width: 8px;
                    height: 8px;
                  }
                  ::-webkit-scrollbar-track {
                    background: rgba(0, 0, 0, 0.1);
                    border-radius: 4px;
                  }
                  ::-webkit-scrollbar-thumb {
                    background: rgba(255, 255, 255, 0.2);
                    border-radius: 4px;
                  }
                  ::-webkit-scrollbar-thumb:hover {
                    background: rgba(255, 255, 255, 0.4);
                  }

                  body, html {
                    font-family: 'Satoshi', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif !important;
                    color: rgba(255, 255, 255, 0.9) !important;
                  }

                  body.options-page {
                    background: transparent !important;
                  }

                  /* Keep the page's own flex layout; only the host adds a titlebar. */
                  #glassy-content {
                    flex: 1;
                    min-height: 0;
                    display: flex;
                    flex-direction: column;
                    padding: 0 !important;
                    overflow: hidden !important;
                    -webkit-app-region: no-drag !important;
                    background: rgba(20, 20, 25, 0.35) !important;
                    border-top: 1px solid rgba(255, 255, 255, 0.08);
                  }

                  #glassy-content > .head-slot,
                  #glassy-content > .pop__foot {
                    flex: none;
                  }

                  #glassy-content > #options {
                    flex: 1;
                    min-height: 0;
                  }

                  #navbar {
                    background: transparent !important;
                    border-bottom: 1px solid rgba(255, 255, 255, 0.1) !important;
                    padding: 0 0 1rem 0 !important;
                    margin-bottom: 1.5rem !important;
                    display: flex !important;
                    justify-content: space-between !important;
                    align-items: center !important;
                  }

                  #navbar h1 {
                    font-size: 1.2rem !important;
                    font-weight: 700 !important;
                    text-shadow: 0 2px 10px rgba(0, 0, 0, 0.2) !important;
                    margin: 0 !important;
                  }

                  #navbar h1 img {
                    border-radius: 20%;
                    box-shadow: 0 4px 10px rgba(0, 0, 0, 0.3);
                  }

                  .heading {
                    display: flex;
                    align-items: baseline;
                    gap: 8px;
                  }

                  .heading span {
                    font-size: 0.7rem !important;
                    background: rgba(255, 255, 255, 0.1);
                    padding: 2px 6px;
                    border-radius: 8px;
                    color: #23d5ab;
                  }

`;

export function settingsWindowThemeCss(): string {
  return WINDOW_CHROME_CSS + OPTIONS_CSS;
}
