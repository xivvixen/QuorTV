/* eslint-disable @typescript-eslint/no-explicit-any,no-console,no-case-declarations */

import {
  buildDoubanRecommendUrl,
  categoryToRecommendParams,
} from './douban';
import { DoubanItem, DoubanResult } from './types';

interface DoubanCategoriesParams {
  kind: 'tv' | 'movie';
  category: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}

interface DoubanCategoryApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    pic: {
      large: string;
      normal: string;
    };
    rating: {
      value: number;
    };
  }>;
}

interface DoubanListApiResponse {
  total: number;
  subjects: Array<{
    id: string;
    title: string;
    card_subtitle: string;
    cover: string;
    rate: string;
  }>;
}

interface DoubanRecommendApiResponse {
  total: number;
  items: Array<{
    id: string;
    title: string;
    year: string;
    type: string;
    pic: {
      large: string;
      normal: string;
    };
    rating: {
      value: number;
    };
  }>;
}

/**
 * 带超时的 fetch 请求
 */
async function fetchWithTimeout(
  url: string,
  proxyUrl: string
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000); // 10秒超时

  // 检查是否使用代理
  const finalUrl =
    proxyUrl === 'https://cors-anywhere.com/'
      ? `${proxyUrl}${url}`
      : proxyUrl
        ? `${proxyUrl}${encodeURIComponent(url)}`
        : url;

  const fetchOptions: RequestInit = {
    signal: controller.signal,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      Referer: 'https://movie.douban.com/',
      Accept: 'application/json, text/plain, */*',
    },
  };

  try {
    const response = await fetch(finalUrl, fetchOptions);
    clearTimeout(timeoutId);
    return response;
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

function getDoubanProxyConfig(): {
  proxyType:
  | 'direct'
  | 'cors-proxy-zwei'
  | 'cmliussss-cdn-tencent'
  | 'cmliussss-cdn-ali'
  | 'cors-anywhere'
  | 'custom';
  proxyUrl: string;
} {
  const doubanProxyType =
    localStorage.getItem('doubanDataSource') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_PROXY_TYPE ||
    'direct';
  const doubanProxy =
    localStorage.getItem('doubanProxyUrl') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_PROXY ||
    '';
  return {
    proxyType: doubanProxyType,
    proxyUrl: doubanProxy,
  };
}

/**
 * 浏览器端豆瓣分类数据获取函数
 */
export async function fetchDoubanCategories(
  params: DoubanCategoriesParams,
  proxyUrl: string,
  useTencentCDN = false,
  useAliCDN = false
): Promise<DoubanResult> {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;

  // 验证参数
  if (!['tv', 'movie'].includes(kind)) {
    throw new Error('kind 参数必须是 tv 或 movie');
  }

  if (!category || !type) {
    throw new Error('category 和 type 参数不能为空');
  }

  if (pageLimit < 1 || pageLimit > 100) {
    throw new Error('pageLimit 必须在 1-100 之间');
  }

  if (pageStart < 0) {
    throw new Error('pageStart 不能小于 0');
  }

  const target = useTencentCDN
    ? `https://m.douban.cmliussss.net/rexxar/api/v2/subject/recent_hot/${kind}?start=${pageStart}&limit=${pageLimit}&category=${category}&type=${type}`
    : useAliCDN
      ? `https://m.douban.cmliussss.com/rexxar/api/v2/subject/recent_hot/${kind}?start=${pageStart}&limit=${pageLimit}&category=${category}&type=${type}`
      : `https://m.douban.com/rexxar/api/v2/subject/recent_hot/${kind}?start=${pageStart}&limit=${pageLimit}&category=${category}&type=${type}`;

  try {
    let items: DoubanCategoryApiResponse['items'] = [];
    try {
      const response = await fetchWithTimeout(
        target,
        useTencentCDN || useAliCDN ? '' : proxyUrl
      );
      if (response.ok) {
        const doubanData: DoubanCategoryApiResponse = await response.json();
        items = doubanData.items || [];
      }
    } catch {
      items = [];
    }

    if (items.length === 0) {
      return await fetchDoubanRecommends(
        {
          ...categoryToRecommendParams({
            kind,
            category,
            type,
            pageLimit,
            pageStart,
          }),
          kind,
        },
        proxyUrl,
        useTencentCDN,
        useAliCDN
      );
    }

    // 转换数据格式
    const list: DoubanItem[] = items.map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.pic?.normal || item.pic?.large || '',
      rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
      year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
    }));

    return {
      code: 200,
      message: '获取成功',
      list: list,
    };
  } catch (error) {
    throw new Error(`获取豆瓣分类数据失败: ${(error as Error).message}`);
  }
}

async function fetchServerDoubanCategories(
  params: DoubanCategoriesParams
): Promise<DoubanResult> {
  const { kind, category, type, pageLimit = 20, pageStart = 0 } = params;
  const response = await fetch(
    `/api/douban/categories?kind=${encodeURIComponent(kind)}&category=${encodeURIComponent(category)}&type=${encodeURIComponent(type)}&limit=${pageLimit}&start=${pageStart}`
  );
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

/**
 * 统一的豆瓣分类数据获取函数，根据代理设置选择使用服务端 API 或客户端代理获取；
 * 客户端第三方代理（如 cmliussss CDN / CORS 代理）失败时自动静默回退至本机服务端 API。
 */
export async function getDoubanCategories(
  params: DoubanCategoriesParams
): Promise<DoubanResult> {
  const { proxyType, proxyUrl } = getDoubanProxyConfig();
  const tryClient = async (): Promise<DoubanResult | null> => {
    switch (proxyType) {
      case 'cors-proxy-zwei':
        return await fetchDoubanCategories(params, 'https://ciao-cors.is-an.org/');
      case 'cmliussss-cdn-tencent':
        return await fetchDoubanCategories(params, '', true, false);
      case 'cmliussss-cdn-ali':
        return await fetchDoubanCategories(params, '', false, true);
      case 'cors-anywhere':
        return await fetchDoubanCategories(params, 'https://cors-anywhere.com/');
      case 'custom':
        return await fetchDoubanCategories(params, proxyUrl);
      case 'direct':
      default:
        return null;
    }
  };

  if (proxyType !== 'direct') {
    try {
      const clientRes = await tryClient();
      if (clientRes && Array.isArray(clientRes.list) && clientRes.list.length > 0) {
        return clientRes;
      }
    } catch {
      // 客户端代理在移动网络/无 VPN 环境下可能不可达，自动静默回退到服务端接口
    }
  }

  try {
    return await fetchServerDoubanCategories(params);
  } catch (error) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('globalError', {
          detail: { message: '获取豆瓣分类数据失败' },
        })
      );
    }
    throw new Error(`获取豆瓣分类数据失败: ${(error as Error).message}`);
  }
}

interface DoubanListParams {
  tag: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
}

async function fetchServerDoubanList(
  params: DoubanListParams
): Promise<DoubanResult> {
  const { tag, type, pageLimit = 20, pageStart = 0 } = params;
  const response = await fetch(
    `/api/douban?tag=${encodeURIComponent(tag)}&type=${encodeURIComponent(type)}&pageSize=${pageLimit}&pageStart=${pageStart}`
  );
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

export async function getDoubanList(
  params: DoubanListParams
): Promise<DoubanResult> {
  const { proxyType, proxyUrl } = getDoubanProxyConfig();
  const tryClient = async (): Promise<DoubanResult | null> => {
    switch (proxyType) {
      case 'cors-proxy-zwei':
        return await fetchDoubanList(params, 'https://ciao-cors.is-an.org/');
      case 'cmliussss-cdn-tencent':
        return await fetchDoubanList(params, '', true, false);
      case 'cmliussss-cdn-ali':
        return await fetchDoubanList(params, '', false, true);
      case 'cors-anywhere':
        return await fetchDoubanList(params, 'https://cors-anywhere.com/');
      case 'custom':
        return await fetchDoubanList(params, proxyUrl);
      case 'direct':
      default:
        return null;
    }
  };

  if (proxyType !== 'direct') {
    try {
      const clientRes = await tryClient();
      if (clientRes && Array.isArray(clientRes.list) && clientRes.list.length > 0) {
        return clientRes;
      }
    } catch {
      // 自动回退到服务端接口
    }
  }

  try {
    return await fetchServerDoubanList(params);
  } catch (error) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('globalError', {
          detail: { message: '获取豆瓣列表数据失败' },
        })
      );
    }
    throw new Error(`获取豆瓣列表数据失败: ${(error as Error).message}`);
  }
}

export async function fetchDoubanList(
  params: DoubanListParams,
  proxyUrl: string,
  useTencentCDN = false,
  useAliCDN = false
): Promise<DoubanResult> {
  const { tag, type, pageLimit = 20, pageStart = 0 } = params;

  // 验证参数
  if (!tag || !type) {
    throw new Error('tag 和 type 参数不能为空');
  }

  if (!['tv', 'movie'].includes(type)) {
    throw new Error('type 参数必须是 tv 或 movie');
  }

  if (pageLimit < 1 || pageLimit > 100) {
    throw new Error('pageLimit 必须在 1-100 之间');
  }

  if (pageStart < 0) {
    throw new Error('pageStart 不能小于 0');
  }

  const target = useTencentCDN
    ? `https://movie.douban.cmliussss.net/j/search_subjects?type=${type}&tag=${tag}&sort=recommend&page_limit=${pageLimit}&page_start=${pageStart}`
    : useAliCDN
      ? `https://movie.douban.cmliussss.com/j/search_subjects?type=${type}&tag=${tag}&sort=recommend&page_limit=${pageLimit}&page_start=${pageStart}`
      : `https://movie.douban.com/j/search_subjects?type=${type}&tag=${tag}&sort=recommend&page_limit=${pageLimit}&page_start=${pageStart}`;

  try {
    const response = await fetchWithTimeout(
      target,
      useTencentCDN || useAliCDN ? '' : proxyUrl
    );

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const doubanData: DoubanListApiResponse = await response.json();

    // 转换数据格式
    const list: DoubanItem[] = doubanData.subjects.map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.cover,
      rate: item.rate,
      year: item.card_subtitle?.match(/(\d{4})/)?.[1] || '',
    }));

    return {
      code: 200,
      message: '获取成功',
      list: list,
    };
  } catch (error) {
    throw new Error(`获取豆瓣列表数据失败: ${(error as Error).message}`);
  }
}

interface DoubanRecommendsParams {
  kind: 'tv' | 'movie';
  pageLimit?: number;
  pageStart?: number;
  category?: string;
  format?: string;
  label?: string;
  region?: string;
  year?: string;
  platform?: string;
  sort?: string;
}

export async function getDoubanRecommends(
  params: DoubanRecommendsParams
): Promise<DoubanResult> {
  const {
    kind,
    pageLimit = 20,
    pageStart = 0,
    category,
    format,
    label,
    region,
    year,
    platform,
    sort,
  } = params;
  const { proxyType, proxyUrl } = getDoubanProxyConfig();
  if (proxyType !== 'direct') {
    try {
      let clientRes: DoubanResult | null = null;
      switch (proxyType) {
        case 'cors-proxy-zwei':
          clientRes = await fetchDoubanRecommends(params, 'https://ciao-cors.is-an.org/');
          break;
        case 'cmliussss-cdn-tencent':
          clientRes = await fetchDoubanRecommends(params, '', true, false);
          break;
        case 'cmliussss-cdn-ali':
          clientRes = await fetchDoubanRecommends(params, '', false, true);
          break;
        case 'cors-anywhere':
          clientRes = await fetchDoubanRecommends(params, 'https://cors-anywhere.com/');
          break;
        case 'custom':
          clientRes = await fetchDoubanRecommends(params, proxyUrl);
          break;
      }
      if (clientRes && Array.isArray(clientRes.list) && clientRes.list.length > 0) {
        return clientRes;
      }
    } catch {
      // 自动回退服务端
    }
  }
  const response = await fetch(
    `/api/douban/recommends?kind=${encodeURIComponent(kind)}&limit=${pageLimit}&start=${pageStart}&category=${encodeURIComponent(category || '')}&format=${encodeURIComponent(format || '')}&region=${encodeURIComponent(region || '')}&year=${encodeURIComponent(year || '')}&platform=${encodeURIComponent(platform || '')}&sort=${encodeURIComponent(sort || '')}&label=${encodeURIComponent(label || '')}`
  );
  return response.json();
}

async function fetchDoubanRecommends(
  params: DoubanRecommendsParams,
  proxyUrl: string,
  useTencentCDN = false,
  useAliCDN = false
): Promise<DoubanResult> {
  const { kind } = params;
  const baseOrigin = useTencentCDN
    ? 'https://m.douban.cmliussss.net'
    : useAliCDN
      ? 'https://m.douban.cmliussss.com'
      : 'https://m.douban.com';
  const target = buildDoubanRecommendUrl(baseOrigin, {
    ...params,
    kind,
  });
  console.log(target);
  try {
    const response = await fetchWithTimeout(
      target,
      useTencentCDN || useAliCDN ? '' : proxyUrl
    );

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const doubanData: DoubanRecommendApiResponse = await response.json();
    const list: DoubanItem[] = doubanData.items
      .filter((item) => item.type == 'movie' || item.type == 'tv')
      .map((item) => ({
        id: item.id,
        title: item.title,
        poster: item.pic?.normal || item.pic?.large || '',
        rate: item.rating?.value ? item.rating.value.toFixed(1) : '',
        year: item.year,
      }));

    return {
      code: 200,
      message: '获取成功',
      list: list,
    };
  } catch (error) {
    throw new Error(`获取豆瓣推荐数据失败: ${(error as Error).message}`);
  }
}
