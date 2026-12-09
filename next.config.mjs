/** @type {import('next').NextConfig} */
export default {
  async headers() {
    return [{ source: '/voice-widget.js', headers: [{ key: 'Cache-Control', value: 'public, max-age=300, s-maxage=300' }, { key: 'Access-Control-Allow-Origin', value: '*' }] }]
  },
}
