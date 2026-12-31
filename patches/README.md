# Серия Vultisig Forge

Патчи применяются по возрастанию номера через `git apply --index` в отдельной рабочей копии после установки строго по lock-файлу. Состав выпуска фиксируется в `release.json`.

| Патч | Назначение | Зависимости |
|---|---|---|
| [0001](0001-zero-swap-fees.patch) | [Нулевая комиссия клиента](0001-zero-swap-fees.md) | Нет |
| [0002](0002-advanced-settings.patch) | [Расширенные настройки](0002-advanced-settings.md) | Нет |
| [0003](0003-no-promotions.patch) | [Скрытие рекламных предложений](0003-no-promotions.md) | Нет |
| [0004](0004-clean-settings.patch) | [Настройки по варианту B](0004-clean-settings.md) | Нет |
| [0005](0005-lazy-defi.patch) | [Открытие Earn по требованию](0005-lazy-defi.md) | Нет |
| [0006](0006-extended-password-cache.patch) | [Запоминание пароля Fast Vault на 6 часов](0006-extended-password-cache.md) | Нет |
| [0007](0007-skip-transfer-checkboxes.patch) | [Убрать парные подтверждения перевода и обмена](0007-skip-transfer-checkboxes.md) | Нет |
| [0008](0008-solana-swap-quotes.patch) | [Котировки из Solana через LI.FI и SwapKit](0008-solana-swap-quotes.md) | Нет |
| [0009](0009-magic-payments.patch) | [Magic — оплата и пополнение из портфеля](0009-magic-payments.md) | 0007 для контекста SendVerify, 0008 для маршрутов Solana |
| [0010](0010-magic-invoice.patch) | [Распознавание счёта и открытие Magic в боковой панели](0010-magic-invoice.md) | 0009 |
| [0011](0011-magic-auto-fast-sign.patch) | [Auto Fast Sign для одного маршрута Magic](0011-magic-auto-fast-sign.md) | 0006, 0009, 0010 |
| [0012](0012-forge-updates.patch) | [Уведомление о релизе Forge](0012-forge-updates.md) | Упаковщик Forge |
| [0013](0013-blockaid-token-value.patch) | [Нулевая сумма нативной монеты для ERC-20 в Blockaid](0013-blockaid-token-value.md) | core-mpc 5.2.0 |
| [0014](0014-forge-diagnostics.patch) | [Журнал диагностики в настройках](0014-forge-diagnostics.md) | 0009, 0010, 0011 |
| [0015](0015-vault-setup-fallback.patch) | [Создание хранилища без Rive](0015-vault-setup-fallback.md) | Нет |
| [0016](0016-rive-canvas.patch) | [Переход с WebGL 2 на Canvas 2D](0016-rive-canvas.md) | 0014, 0015 |
| [0017](0017-magic-enable-asset.patch) | [Включение сети и актива по клику на счёт](0017-magic-enable-asset.md) | 0010, 0014 |
| [0018](0018-magic-time.patch) | [Оценка времени маршрута Magic](0018-magic-time.md) | 0009, контекст 0010 и 0011 |
| [0019](0019-utxo-swap-amount.patch) | [Резерв комиссии и сверка суммы Swap в UTXO-сетях](0019-utxo-swap-amount.md) | Нет |

## Границы Magic

0009 отвечает за ручной ввод и исполнение маршрута. 0010 добавляет чтение счёта, включая кнопку на странице и боковую панель. 0011 затрагивает штатные компоненты подписи и снимается отдельно, сохраняя ручную оплату распознанного счёта. Если убрать 0010, нужно также снять или адаптировать 0011, поскольку он зависит от проверки счёта и настроек. 0017 отвечает за настройку и изменение списка сетей и активов после клика на счёт. Его можно снять отдельно, сохранив распознавание уже включённых активов. 0018 добавляет время только к показу уже выбранного маршрута и снимается вместе с извлечением времени из ответов SDK. Изменения каждого пути вносятся в соответствующий патч.
