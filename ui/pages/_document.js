import { Html, Head, Main, NextScript } from 'next/document';

// next dev needs eval for fast refresh, so the strict policy is for the built app only
const CONTENT_SECURITY_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data:; font-src 'self' data:; connect-src 'none'; object-src 'none'";

export default function Document() {
  return <Html lang="en">
    <Head>{process.env.NODE_ENV === 'production' && <meta httpEquiv="Content-Security-Policy" content={CONTENT_SECURITY_POLICY} />}</Head>
    <body><Main /><NextScript /></body>
  </Html>;
}
