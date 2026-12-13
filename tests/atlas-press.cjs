// Exercise the interactive hit area, not an unattached pointerup on its label.
module.exports = async function pressAtlas(page, name) {
  const [x, y] = await page.evaluate(id => {
    const g = window.__game, menu = g.scene.getScene('Menu');
    const find = o => o.name === id ? o : o.list?.map(find).find(Boolean);
    const obj = find(menu.codexOverlay || menu.children);
    if (!obj?.input?.enabled) throw Error('No active Atlas control: ' + id);
    const b = obj.getBounds(), c = g.canvas.getBoundingClientRect();
    if (b.width < 44 || b.height < 44) throw Error('Small Atlas control: ' + id);
    return [c.x + b.centerX * c.width / menu.scale.width, c.y + b.centerY * c.height / menu.scale.height];
  }, name);
  await page.touchscreen.tap(x, y);
  await page.waitForTimeout(130);
};
