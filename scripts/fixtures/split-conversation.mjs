export async function splitConversation(pane, direction = '向右分屏') {
  await pane.getByRole('button', {name:'更多对话操作', exact:true}).click();
  await pane.getByRole('menuitem', {name:'分栏', exact:true}).press('ArrowRight');
  await pane.getByRole('menuitem', {name:direction, exact:true}).click();
}
