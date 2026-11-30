package narutoos.daily
{
    import flash.display.DisplayObject;
    import flash.display.DisplayObjectContainer;
    import flash.display.InteractiveObject;
    import flash.display.Sprite;
    import flash.events.Event;
    import flash.events.IEventDispatcher;
    import flash.events.MouseEvent;
    import flash.events.TimerEvent;
    import flash.utils.Timer;
    import flash.utils.getDefinitionByName;
    import flash.utils.getQualifiedClassName;

    /** Owns one native home-button click and its scene-change receipt before quiz navigation. */
    public final class NativeReturnHome
    {
        private var owner:Sprite;
        private var finished:Function;
        private var progress:Function;
        private var logger:DailyTrace;
        private var poll:Timer;
        private var deadline:Timer;
        private var commands:IEventDispatcher;
        private var command:IEventDispatcher;
        private var clicking:Boolean;
        private var clicked:Boolean;
        private var confirmed:Boolean;

        public function NativeReturnHome(owner:Sprite, finished:Function, progress:Function,
                                         logger:DailyTrace, timeout:int)
        {
            this.owner = owner;
            this.finished = finished;
            this.progress = progress;
            this.logger = logger;
            deadline = new Timer(timeout, 1);
        }

        public function get running():Boolean { return poll != null; }

        public function start():void
        {
            if (running || owner.stage == null) return;
            poll = new Timer(120);
            poll.addEventListener(TimerEvent.TIMER, tick);
            owner.addEventListener(Event.REMOVED_FROM_STAGE, removed);
            deadline.start();
            poll.start();
            if (progress != null) progress("忍者测验：先返回木叶，等待回城完成");
            tick(null);
        }

        private function tick(event:TimerEvent):void
        {
            if (!running) return;
            if (deadline.currentCount != 0)
            {
                complete(false, clicked ? "返回木叶未确认完成，测验尚未开始，请回城后重试。" :
                    "返回木叶按钮暂不可用或角色受阻，测验尚未开始。");
                return;
            }
            try
            {
                var application:Object = getDefinitionByName("base.ApplicationData").singleton;
                var battle:Object = application.getModel("battleStart");
                var world:Object = application.globelInfo;
                var stateType:Class = getDefinitionByName("user.def.UserStateDef") as Class;
                if (battle == null || battle.isFighting || application.isFightLock || world == null ||
                    int(world.sceneId) <= 0 || world.sceneId != world.sceneToId || application.selfInfo == null ||
                    application.selfInfo.state == null ||
                    !application.selfInfo.state.getFlagByName(String(stateType.ACTION_CAN_WALK_TO_DEST))) return;
                var boxes:Array = getDefinitionByName("com.tencent.morefun.naruto.plugin.ui.box.BoxManager").showingList as Array;
                if (boxes == null) return;
                for each (var box:Object in boxes)
                    if (box != null && box.modal && box.stage === owner.stage && (box.isShow || box.isShowing)) return;
                if (int(world.sceneId) == 2015002 && (!clicked || confirmed))
                {
                    if (logger != null) logger.event("home-ready", "return-home", "starting");
                    complete(true, "");
                    return;
                }
                if (clicked) return;
                var scenes:Object = getDefinitionByName("world.SceneConfig");
                if (scenes.isWorldBoss(int(world.sceneId)) || scenes.isRumorScene(int(world.sceneId)))
                {
                    complete(false, "当前位于特殊活动地图，请手动返回木叶后再开始测验。");
                    return;
                }
                var button:InteractiveObject = homeButton(owner.stage);
                if (!usable(button)) return;
                commands = getDefinitionByName("com.tencent.morefun.framework.apf.core.facade.Facade")
                    .getInstance().commandManager as IEventDispatcher;
                if (commands == null) return;
                commands.addEventListener("commandRequest", requested, false, int.MAX_VALUE);
                commands.addEventListener("commandCancel", stopped);
                commands.addEventListener("commandLoadError", stopped);
                clicked = clicking = true;
                if (logger != null) logger.event("home-click", "return-home", "return-home");
                try { button.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false)); }
                finally { clicking = false; }
                if (running && command == null)
                    complete(false, "游戏未发出可确认的返回木叶请求，测验尚未开始。");
            }
            catch (error:Error)
            {
                complete(false, "无法确认返回木叶状态，测验尚未开始。");
            }
        }

        private function requested(event:Event):void
        {
            var candidate:Object = Object(event).command;
            if (!running || !clicking || command != null || candidate == null ||
                getQualifiedClassName(candidate) != "player.commands::RequestGohomeCommand") return;
            command = candidate as IEventDispatcher;
            if (command == null) return;
            command.addEventListener("finish", receipt);
            command.addEventListener("faild", receipt);
        }

        private function stopped(event:Event):void
        {
            if (!running || command == null || Object(event).command !== command) return;
            complete(false, event.type == "commandCancel" ? "返回木叶已取消，测验尚未开始。" :
                "返回木叶资源加载失败，测验尚未开始。");
        }

        private function receipt(event:Event):void
        {
            if (!running || event.currentTarget !== command) return;
            if (event.type == "faild") { complete(false, "返回木叶失败，测验尚未开始。"); return; }
            confirmed = true;
            if (logger != null) logger.event("home-receipt", "return-home", "return-home");
        }

        private static function homeButton(root:DisplayObjectContainer):InteractiveObject
        {
            if (getQualifiedClassName(root) == "com.tencent.morefun.naruto.plugin.hud.view.stateBar::StateBarView")
            {
                for (var j:int = 0; j < root.numChildren; j++)
                {
                    var skin:DisplayObjectContainer = root.getChildAt(j) as DisplayObjectContainer;
                    if (skin != null && getQualifiedClassName(skin) == "ui.naruto::StateBarUI")
                        return skin.getChildByName("gohome") as InteractiveObject;
                }
                return null;
            }
            for (var i:int = 0; i < root.numChildren; i++)
            {
                var child:DisplayObjectContainer = root.getChildAt(i) as DisplayObjectContainer;
                if (child == null) continue;
                var found:InteractiveObject = homeButton(child);
                if (found != null) return found;
            }
            return null;
        }

        private function usable(button:InteractiveObject):Boolean
        {
            if (button == null || button.stage !== owner.stage || !button.mouseEnabled) return false;
            for (var item:DisplayObject = button; item != null; item = item.parent)
            {
                if (!item.visible || (item.parent != null && !item.parent.mouseChildren)) return false;
            }
            return true;
        }

        private function removed(event:Event):void { cancel(); }

        private function complete(success:Boolean, message:String):void
        {
            var callback:Function = finished;
            cancel();
            if (callback != null) callback(success, message);
        }

        public function cancel():void
        {
            deadline.reset();
            if (poll != null) { poll.stop(); poll.removeEventListener(TimerEvent.TIMER, tick); poll = null; }
            owner.removeEventListener(Event.REMOVED_FROM_STAGE, removed);
            if (commands != null)
            {
                commands.removeEventListener("commandRequest", requested);
                commands.removeEventListener("commandCancel", stopped);
                commands.removeEventListener("commandLoadError", stopped);
            }
            if (command != null) { command.removeEventListener("finish", receipt); command.removeEventListener("faild", receipt); }
            commands = null;
            command = null;
            finished = null;
        }
    }
}
