<p><picture>
  <source media="(max-width: 600px)" srcset="docs/banner-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner-dark.svg">
  <img src="docs/banner-light.svg" width="100%" alt="Animated Status для BetterDiscord">
</picture></p>

Плагин для [BetterDiscord](https://betterdiscord.app). Вы задаёте несколько кадров с текстом и эмодзи, а он по очереди ставит их в статус Discord.

Это рабочая версия плагина от [toluschr](https://github.com/toluschr/BetterDiscord-Animated-Status) и SirSlender. Оригинал сломался после обновлений Discord: не мог получить доступ к аккаунту. Здесь эта часть переписана под нынешний BetterDiscord.

> [!WARNING]
> Правила Discord запрещают изменённые клиенты и автоматические действия от имени аккаунта. Пользуйтесь на свой риск.

## Установка

1. Скачайте [`Animated_Status.plugin.js`](Animated_Status.plugin.js).
2. В Discord откройте *Настройки* → *Плагины* → *Открыть папку плагинов* и положите файл туда.
3. Включите плагин и перезагрузите Discord: <kbd>Ctrl</kbd>+<kbd>R</kbd>.
4. Откройте настройки плагина, добавьте кадры и нажмите **Save**.

## Кадры

| Поле | Что писать |
|---|---|
| **Text** | Текст статуса |
| **👍** | Эмодзи |
| **Nitro ID** | Номер своего эмодзи. Поле видно только с Nitro |
| **Time** | Сколько держать кадр, в миллисекундах. Пусто: общее время сверху |

Кадрами удобно управлять с клавиатуры:

| Клавиши | Действие |
|---|---|
| <kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Передвинуть кадр |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Добавить кадр выше или ниже |
| <kbd>Shift</kbd>+<kbd>Delete</kbd> | Удалить кадр |

## Как часто менять

| Время кадра | Что будет |
|---|---|
| **от 5000 до 10000 мс** | Лучше всего: меняется заметно, а Discord не считает это спамом |
| 2900 мс | Меньше плагин не разрешит. Скорее всего, Discord ответит ошибкой `429`, тогда время нужно увеличить |

## Живой текст

Если поле начинается с `eval `, плагин выполнит остальное как JavaScript и подставит результат. Например, часы:

```javascript
eval let fmt=t=>(t<10?'0':'')+t; let d=new Date(); `${fmt(d.getHours())}:${fmt(d.getMinutes())}`
```

> [!CAUTION]
> Такой код получает полный доступ к вашему Discord. Не вставляйте чужие строки, если не понимаете, что они делают.

## Авторы и лицензия

Оригинал: [toluschr](https://github.com/toluschr) и SirSlender. Эта версия: [KimberlyWay](https://github.com/KimberlyWay). Лицензия [MIT](LICENSE).
