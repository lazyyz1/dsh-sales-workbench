import { statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { createBusinessProfile, defaultBusinessProfile, legacyProducts, retiredProducts, validateBusinessProfile } from '../sales-inbox/business-profile.mjs';
import { createWorkbench } from '../sales-inbox/store/index.mjs';
import { databaseName } from '../sales-inbox/store/schema.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';

export function migrateProducts(folder, { dryRun = false, env = process.env } = {}) {
  if (!folder || !statSync(join(folder, databaseName), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('请用 --data-dir 指定已有工作台数据库的目录');
  }
  const storage = createWorkbench(folder, null, { sqlite: true });
  const settings = createWorkbenchConfig(folder, { env, storage, readOnly: true });
  try {
    const current = settings.get('business_profile');
    if (!current) throw new Error('未找到已有业务配置，请核对数据目录');
    const retiredIds = new Set([...legacyProducts, ...retiredProducts].map(row => row.productId));
    const retired = current.products.filter(row => retiredIds.has(row.productId));
    const retained = current.products.filter(row => !retiredIds.has(row.productId));
    const feishu = settings.get('feishu') || {};
    function sharedNode(field, fallback) {
      const nodes = [...new Set(retired.map(row => row[field]).filter(Boolean))];
      if (nodes.length > 1 && !fallback) throw new Error('旧目录有多个知识节点，请先核对产品与销售原则的公共节点');
      return nodes.length === 1 ? nodes[0] : fallback || '';
    }
    const defaults = defaultBusinessProfile({ feishu: {
      product: sharedNode('knowledgeNode', feishu.product),
      principles: sharedNode('principlesNode', feishu.principles),
    } }).products;
    const products = [...retained, ...defaults.filter(row => !retained.some(item => item.productId === row.productId))];
    validateBusinessProfile({ ...current, products });
    const changed = !isDeepStrictEqual(products, current.products);
    if (changed && !dryRun) {
      // 第 1 版的非产品配置通常动态读取默认值。迁移须保留库内所有其他已存字段。
      const writable = createWorkbenchConfig(folder, { env, storage });
      try {
        const profile = createBusinessProfile({ settings: writable, storage, defaults: () => current });
        profile.update({ action: 'save', revision: current.revision, profile: { products } });
      } finally {
        writable.clear();
      }
    }
    return { dryRun, changed, before: { revision: current.revision, products: current.products },
      after: { revision: current.revision + Number(changed), products } };
  } finally {
    settings.clear();
    storage.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, 'dry-run': { type: 'boolean' } } });
    console.log(JSON.stringify(migrateProducts(values['data-dir'], { dryRun: values['dry-run'] }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
