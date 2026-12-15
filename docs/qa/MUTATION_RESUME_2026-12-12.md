## OFELIYA: возобновление после мутации и читаемость контакта

База: `a6621e22b92dae0e9da08837027b495a57e91710`. Два отдельных продуктовых коммита:
- `592c986069d5aec5399826240886e44b35b588f4`: закрытие последней карточки, включая эволюцию и легендарную церемонию, больше не запускает бой. Нужен новый жест в игровой зоне или нажатие стрелки/WASD/Enter/Space. Тот же жест передаётся стику; касание HUD, отпускание карточки и возврат приложения бой не запускают. Пауза сохраняет только неизрасходованный остаток окна защиты от предыдущего удара.
- `958844ffa7d5175fbd0092d93d0c2ddce581c280`: при попадании тело героя больше не мигает и не заливается белым; локальный ободок, направленный индикатор, звуки и отклик сохранены. Пик полноэкранной вспышки урона ограничен 0,14; в режиме reduced motion вспышка урона отключена. Цветовые эффекты наград не менялись.

## Проверка

На локальном Vite через настоящий вход из меню в Chromium, touch, 390×844 и 320×568. В контактном тесте враг, HP, триггер меню и остаток защиты подготовлены тестом, не заявляем воспроизведение точного расклада с телефона.
- База: из 520 мс защиты при быстром выборе на первом кадре оставалось ~287 мс, после дополнительного ожидания 1300 мс попадание уже на первом кадре без нового ввода (35 → ~27 HP); при 7 HP без защиты наступало поражение.
- После: 5/5 сценариев `node scripts/mutation-resume-smoke.cjs`. До нового ввода ни одного игрового кадра; HP и счётчик забега стоят. Быстрый и отложенный выбор дают ~503 мс после одного кадра из тех же 520 мс. Без исходной защиты попадание, в том числе смертельное, возможно сразу после **нового** ввода. Новой защиты, отталкивания и изменений баланса нет.
- Отдельно прошли естественный первый выбор без подготовки состояния, управление, пауза, проверка выбора, легендарная церемония, переход этапа и имитация хостов на коммите 592c986. На 958844f: biological-impact 3/3 (Canvas full/reduced, WebGL full, 0 отклонений), gameplay-comprehension 6 размеров экрана, проверки onboarding, language, mutation-copy, mutation-before-after, b2b4-fixes, presentation.
- `VITE_RELEASE_SHA=958844ffa7d5175fbd0092d93d0c2ddce581c280 npm run build`: 0. Без VITE_RELEASE_SHA локальное штампование закономерно останавливается. Проверена обычная сборка, не публикационный build:max.

- notification-ordering прошёл при отдельном запуске в обеих настройках движения; ранее один запуск прерван общим лимитом 65 с, ещё один под нагрузкой не дождался появления туториала за фиксированные 40 мс. Проверка не отключалась и не ослаблялась.

## Перед выпуском

Реальные телефоны MAX/Telegram Android/iOS, полный сравнительный прогон трёх уровней сложности, публикация: **NOT_RUN**. Проверить на устройстве: карточка мгновенно и после чтения, повторная пальцевая посадка, сворачивание/возврат, отложенная легендарная анимация, контакт при малом HP. Черновик, не сливать/не выкатывать.

## Измерения: сценарии в порядке файла scripts/mutation-resume-smoke.cjs

### До: диагностическая запись той же постановки до проверки ожидания ввода

```jsonl
{"profile":"one-hand","wait":0,"shield":true,"before":{"hp":35,"runMs":48.4534000000047,"now":1551,"remaining":520,"paused":true,"dmg":8.0007752544,"mode":"one-hand"},"held":{"hp":35,"runMs":281.4200666666717,"now":2000.9,"remaining":70.09999999999991,"paused":false,"firstTick":{"hp":35,"runMs":65.09340000000469,"now":1784.3,"remaining":286.70000000000005,"paused":false}}}
{"profile":"one-hand","wait":1300,"shield":true,"before":{"hp":35,"runMs":79.88186666666668,"now":1059.5,"remaining":520,"paused":true,"dmg":8.001278109866666,"mode":"one-hand"},"held":{"hp":26.998721890133332,"runMs":312.80853333333397,"now":2809.5,"remaining":466.5999999999999,"paused":false,"firstTick":{"hp":26.998721890133332,"runMs":79.88186666666668,"now":2576.1,"remaining":700,"paused":false}}}
{"profile":"two-hand","wait":1300,"shield":false,"before":{"hp":35,"runMs":78.81813333334735,"now":975.7,"remaining":0,"paused":true,"dmg":8.001261090133333,"mode":"two-hand"},"held":{"hp":26.998738909866667,"runMs":328.43146666668076,"now":2742.3,"remaining":450.0999999999999,"paused":false,"firstTick":{"hp":26.998738909866667,"runMs":78.81813333334735,"now":2492.4,"remaining":700,"paused":false}}}
{"profile":"dual-move","wait":120,"shield":false,"before":{"hp":7,"runMs":63.2616666666666,"now":940.3,"remaining":0,"paused":true,"dmg":8.001012186666667,"mode":"dual-move"},"held":{"hp":-1.0010121866666672,"runMs":63.2616666666666,"now":1273.7,"remaining":700,"paused":true,"firstTick":{"hp":-1.0010121866666672,"runMs":63.2616666666666,"now":1273.7,"remaining":700,"paused":false}}}
{"profile":"one-hand","wait":120,"shield":true,"before":{"hp":35,"runMs":63.266666666666694,"now":1013.7,"remaining":520,"paused":true,"dmg":8.001012266666667,"mode":"one-hand"},"held":{"hp":26.998987733333333,"runMs":279.62,"now":1563.6,"remaining":683.4000000000001,"paused":false,"firstTick":{"hp":35,"runMs":79.91333333333336,"now":1347,"remaining":186.70000000000005,"paused":false}}}
```

### После: новый проверочный скрипт, без изменений

```jsonl
{"profile":"one-hand","wait":0,"shield":true,"before":{"hp":35,"runMs":81.56013333333337,"now":1708.2,"remaining":519.9999999999998,"paused":true,"dmg":8.001304962133334,"mode":"one-hand"},"held":{"hp":35,"runMs":81.56013333333337,"now":1708.2,"remaining":519.9999999999998,"paused":true}}
{"profile":"one-hand","first":{"hp":35,"runMs":98.20013333333338,"now":2274.8,"remaining":503.39999999999964,"paused":false}}
{"profile":"one-hand","wait":1300,"shield":true,"before":{"hp":35,"runMs":83.25333333333334,"now":2277.2,"remaining":520,"paused":true,"dmg":8.001332053333334,"mode":"one-hand"},"held":{"hp":35,"runMs":83.25333333333334,"now":2277.2,"remaining":520,"paused":true}}
{"profile":"one-hand","first":{"hp":35,"runMs":99.90666666666675,"now":4227.1,"remaining":503.2999999999993,"paused":false}}
{"profile":"two-hand","wait":1300,"shield":false,"before":{"hp":35,"runMs":79.9133333333334,"now":1098.3,"remaining":0,"paused":true,"dmg":8.001278613333334,"mode":"two-hand"},"held":{"hp":35,"runMs":79.9133333333334,"now":1098.3,"remaining":0,"paused":true}}
{"profile":"two-hand","first":{"hp":26.998721386666666,"runMs":79.9133333333334,"now":2964.9,"remaining":700,"paused":false}}
{"profile":"two-hand","reduced":false,"contact":{"alpha":1,"tintFill":false,"cue":true,"flash":0.14}}
{"profile":"dual-move","wait":120,"shield":false,"before":{"hp":7,"runMs":64.90666666666668,"now":1124.7,"remaining":0,"paused":true,"dmg":8.001038506666667,"mode":"dual-move"},"held":{"hp":7,"runMs":64.90666666666668,"now":1124.7,"remaining":0,"paused":true}}
{"profile":"dual-move","first":{"hp":-1.0010385066666672,"runMs":64.90666666666668,"now":1791.3,"remaining":700.0000000000002,"paused":false}}
{"profile":"dual-move","reduced":true,"contact":{"alpha":1,"tintFill":false,"cue":true,"flash":0}}
{"profile":"one-hand","wait":120,"shield":true,"before":{"hp":35,"runMs":94.88666666666663,"now":971.6,"remaining":519.9999999999999,"paused":true,"dmg":8.001518186666667,"mode":"one-hand"},"held":{"hp":35,"runMs":94.88666666666663,"now":971.6,"remaining":519.9999999999999,"paused":true}}
{"profile":"one-hand","first":{"hp":35,"runMs":111.52000000000001,"now":1604.9,"remaining":503.39999999999964,"paused":false}}
```
