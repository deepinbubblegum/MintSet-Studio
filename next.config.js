// 最佳实践配置示例
module.exports = {
  // Nothing needs the optimizer, and many of Next's published faults are in it
  images: { unoptimized: true },
  serverExternalPackages: ['@opendocsg/pdf2md', 'pdfjs-dist', '@hyzyla/pdfium'],
  experimental: {
    // Next hands over only the first 10 MB of a larger upload and drops the rest without an error
    middlewareClientMaxBodySize: Number.MAX_SAFE_INTEGER,
    // Loading the task routes goes on with unfinished tasks, so not before somebody asks for them
    preloadEntriesOnStart: false,
    esmExternals: 'loose'
  },
  webpack: (config, { isServer }) => {
    if (!isServer) {
      config.externals.push({
        unpdf: 'window.unpdf',
        'pdfjs-dist': 'window.pdfjsLib'
      });
    } else {
      config.externals.push('pdfjs-dist');
      config.externals.push('@hyzyla/pdfium');
    }
    return config;
  }
};
