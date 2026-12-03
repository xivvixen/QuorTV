/**
 * 通用的豆瓣数据获取函数
 * @param url 请求的URL
 * @returns Promise<T> 返回指定类型的数据
 */
export async function fetchDoubanData<T>(url: string): Promise<T> {
  // 添加超时控制
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000); // 10秒超时

  // 设置请求选项，包括信号和头部
  const fetchOptions = {
    signal: controller.signal,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      Referer: 'https://movie.douban.com/',
      Accept: 'application/json, text/plain, */*',
      Origin: 'https://movie.douban.com',
    },
  };

  try {
    const response = await fetch(url, fetchOptions);
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

export interface DoubanRecommendQueryParams {
  kind: string;
  category?: string;
  format?: string;
  region?: string;
  year?: string;
  platform?: string;
  sort?: string;
  label?: string;
  pageLimit?: number;
  pageStart?: number;
}

/**
 * 将旧 recent_hot 分类参数映射为 /rexxar/api/v2/{kind}/recommend 参数
 */
export function categoryToRecommendParams(params: {
  kind: string;
  category: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}): DoubanRecommendQueryParams {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;
  if (kind === 'movie') {
    const sort =
      category === '最新'
        ? 'R'
        : category === '豆瓣高分' || category === '冷门佳片'
          ? 'S'
          : 'U';
    const label = category === '冷门佳片' ? '冷门佳片' : '';
    const region = ['华语', '欧美', '韩国', '日本'].includes(type) ? type : '';
    return {
      kind: 'movie',
      category: '',
      region,
      sort,
      label,
      pageLimit,
      pageStart,
    };
  }
  const isShow = category === 'show' || type.startsWith('show');
  if (isShow) {
    const region =
      type === 'show_domestic'
        ? '华语'
        : type === 'show_foreign'
          ? '国外'
          : '';
    return {
      kind: 'tv',
      category: '',
      format: '综艺',
      region,
      sort: 'U',
      pageLimit,
      pageStart,
    };
  }
  const cat =
    type === 'tv_animation' || type === 'tv_documentary' ? '电视剧' : '';
  const fmt =
    type === 'tv_animation'
      ? '动画'
      : type === 'tv_documentary'
        ? '纪录片'
        : '电视剧';
  const regionMap: Record<string, string> = {
    tv_domestic: '华语',
    tv_american: '欧美',
    tv_japanese: '日本',
    tv_korean: '韩国',
  };
  return {
    kind: 'tv',
    category: cat,
    format: fmt,
    region: regionMap[type] || '',
    sort: 'U',
    pageLimit,
    pageStart,
  };
}

/**
 * 构建 /rexxar/api/v2/{kind}/recommend 请求 URL
 */
export function buildDoubanRecommendUrl(
  baseOrigin: string,
  params: DoubanRecommendQueryParams
): string {
  const { kind, pageLimit = 20, pageStart = 0 } = params;
  const norm = (v?: string) => (!v || v === 'all' ? '' : v);
  const category = norm(params.category);
  const format = norm(params.format);
  const region = norm(params.region);
  const year = norm(params.year);
  const platform = norm(params.platform);
  const label = norm(params.label);
  let sort = params.sort === 'T' ? '' : params.sort || '';

  const selectedCategories: Record<string, string> = { 类型: category };
  if (format) selectedCategories['形式'] = format;
  if (region) selectedCategories['地区'] = region;

  const tags: string[] = [];
  if (category) tags.push(category);
  if (!category && format) tags.push(format);
  if (label) tags.push(label);
  if (region) tags.push(region);
  if (year) tags.push(year);
  if (platform) tags.push(platform);
  // 豆瓣 movie/recommend 无 tag 且不传 sort 时只返回 8 条占位，补 sort=U 返回完整列表
  if (kind === 'movie' && tags.length === 0 && !sort) {
    sort = 'U';
  }

  const sp = new URLSearchParams();
  sp.append('refresh', '0');
  sp.append('start', pageStart.toString());
  sp.append('count', pageLimit.toString());
  sp.append('selected_categories', JSON.stringify(selectedCategories));
  sp.append('uncollect', 'false');
  sp.append('score_range', '0,10');
  sp.append('tags', tags.join(','));
  if (sort) sp.append('sort', sort);

  return `${baseOrigin}/rexxar/api/v2/${kind}/recommend?${sp.toString()}`;
}
