export default {
  devIndicators: false,
  output: process.env.NEXT_STANDALONE === '1' ? 'standalone' : undefined,
  async rewrites() {
    return [
      {
        source: '/v1/:path*',
        destination: (process.env.API_ORIGIN || 'http://127.0.0.1:3000') + '/v1/:path*',
      },
    ]
  },
}
