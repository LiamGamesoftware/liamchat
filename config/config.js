/*
 * Site configuration.
 *
 * 1. Copy this file to config/config.js
 * 2. Paste your Project URL and PUBLISHABLE key (Supabase dashboard > Settings > API Keys).
 *
 * While both are empty the site runs "on this device only": accounts are saved in
 * the visitor's own browser and nobody else can see them.
 *
 * The publishable key (sb_publishable_...) is meant to be public: Row Level Security
 * protects your data. NEVER put a secret key (sb_secret_...) or service_role key here.
 */
window.PORTFOLIO_CONFIG = {
  appName: 'liamchat',   // the name shown in the page title and headings (the logo picture is assets/images/logo.svg)
  supabaseUrl: 'https://mdbxmdbfngzdlszgeoef.supabase.co',   // e.g. 'https://abcdefgh.supabase.co'
  supabaseKey: 'sb_publishable_UDgOmdaKYeu1meegO26hxg_Rrp0dTur'    // e.g. 'sb_publishable_xxxxxxxxxxxx'
};
