package narutoos.daily
{
    import flash.display.Sprite;
    import flash.events.Event;
    import flash.events.IEventDispatcher;
    import flash.events.MouseEvent;
    import flash.utils.getDefinitionByName;
    import flash.utils.getQualifiedClassName;

    /** Reads and confirms only a native bonus window linked to the locked order. */
    public final class EscortRewardPopup
    {
        public static const ABSENT:String = "absent";
        public static const OPEN:String = "open";
        public static const COVERED:String = "covered";
        public static const RETIRED:String = "retired";

        private static const ITEM_BOX:String =
            "com.tencent.morefun.naruto.plugin.RSModel.modules.popup.system::ItemIconBox";
        private static const REWARD_TASK:String = "task.commands::RequestRewardTaskCommand";
        private static const SHOW_ITEM_BOX:String = "ui.command::ShowItemIconBoxCommand";

        private var owner:Sprite;
        private var rewardTitle:String;
        private var order:int;
        private var commands:IEventDispatcher;
        private var receipt:IEventDispatcher;
        private var inReceipt:Boolean;
        private var showSeen:Boolean;
        private var rewardData:Array;
        private var reward:Object;
        private var clicked:Boolean;

        public function EscortRewardPopup(owner:Sprite, rewardTitle:String)
        {
            this.owner = owner;
            this.rewardTitle = rewardTitle;
        }

        public function watchOrder(order:int):void
        {
            release();
            this.order = order;
            try
            {
                commands = getDefinitionByName("com.tencent.morefun.framework.apf.core.facade.Facade")
                    .getInstance().commandManager as IEventDispatcher;
                if (commands != null)
                    commands.addEventListener("commandRequest", commandRequested, false, int.MAX_VALUE);
            }
            catch (missingCommandObserver:Error) { commands = null; }
        }

        private function commandRequested(event:Event):void
        {
            var command:Object = Object(event).command;
            if (command == null) return;
            var type:String = getQualifiedClassName(command);
            if (type == REWARD_TASK && receipt == null && int(command.id) == order)
            {
                receipt = command as IEventDispatcher;
                if (receipt == null) return;
                // Native order reward handlers create the item box command synchronously
                // during this task-specific FINISH dispatch, before any async UI load.
                receipt.addEventListener("finish", rewardBefore, false, int.MAX_VALUE);
                receipt.addEventListener("finish", rewardAfter, false, int.MIN_VALUE);
                receipt.addEventListener("faild", rewardAfter);
                return;
            }
            if (inReceipt && type == SHOW_ITEM_BOX && String(command.text) == rewardTitle)
            {
                // The native executer preserves the payload object on ItemIconBox.data.
                // A second possible popup in the same callback is ambiguous.
                rewardData = showSeen ? null : command.data as Array;
                showSeen = true;
            }
        }

        private function rewardBefore(event:Event):void
        {
            if (event.currentTarget === receipt) inReceipt = true;
        }

        private function rewardAfter(event:Event):void
        {
            if (event.currentTarget !== receipt) return;
            inReceipt = false;
            detachReceipt();
        }

        private function detachReceipt():void
        {
            if (receipt == null) return;
            receipt.removeEventListener("finish", rewardBefore);
            receipt.removeEventListener("finish", rewardAfter);
            receipt.removeEventListener("faild", rewardAfter);
            receipt = null;
        }

        public function release():void
        {
            if (commands != null) commands.removeEventListener("commandRequest", commandRequested);
            commands = null;
            detachReceipt();
            inReceipt = showSeen = clicked = false;
            rewardData = null;
            reward = null;
        }

        public function observe():String
        {
            var list:Array = showingList();
            if (reward == null && list != null && rewardData != null && rewardData.length != 0)
            {
                for each (var candidate:Object in list)
                {
                    if (!isLinkedBonus(candidate)) continue;
                    if (reward != null)
                    {
                        reward = null;
                        rewardData = null;
                        return ABSENT;
                    }
                    reward = candidate;
                }
            }
            if (reward == null) return ABSENT;
            if (reward.stage == null) return RETIRED;

            // The native list drops closing windows before their exit animation ends.
            var index:int = list == null ? -1 : list.indexOf(reward);
            if (index < 0) return OPEN;
            if (index != list.length - 1) return COVERED;
            if (clicked || !reward.visible || !reward.isShow || !reward.modal) return OPEN;

            var content:Object = reward.content;
            var button:Object = content ? content.getChildByName("okBtn") : null;
            if (button == null || !button.visible || !button.mouseEnabled ||
                !("enabled" in button) || !button.enabled) return OPEN;

            // The native OK handler also plays the received item animation.
            clicked = true;
            button.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false));
            return OPEN;
        }

        /** True after the owned native reward command has identified its payload. */
        public function hasExpectedReward():Boolean
        {
            return rewardData != null || reward != null;
        }

        private function showingList():Array
        {
            try
            {
                var manager:Object = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager");
                return manager.showingList as Array;
            }
            catch (missingNativeBoxManager:Error) { return null; }
            return null;
        }

        private function isLinkedBonus(box:Object):Boolean
        {
            return box != null && box.stage === owner.stage && getQualifiedClassName(box) == ITEM_BOX &&
                box.data === rewardData;
        }
    }
}
