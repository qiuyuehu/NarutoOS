package narutoos.daily
{
    import flash.display.InteractiveObject;
    import flash.events.MouseEvent;
    import flash.utils.getDefinitionByName;

    internal final class WantedNative
    {
        public static function stopCommand(type:String):Object
        {
            var facade:Object = getDefinitionByName("com.tencent.morefun.framework.apf.core.facade.Facade").getInstance();
            var plugin:Object = facade.pluginManager.getPluginInfo(getDefinitionByName("def.PluginDef").AI);
            var domain:Object = plugin != null ? plugin.domain : null;
            var className:String = "com.tencent.morefun.naruto.plugin.ai.commands.StopAICommand";
            if (domain == null || !domain.hasDefinition(className)) return null;
            var stopType:Class = domain.getDefinition(className) as Class;
            return new stopType(type);
        }

        public static function clickable(button:InteractiveObject):Boolean
        {
            return button != null && button.visible && button.mouseEnabled &&
                (!("enabled" in button) || Object(button).enabled);
        }

        public static function click(button:InteractiveObject):void
        {
            button.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true));
        }

        public static function listenToCommand(command:Object, listener:Function):void
        {
            command.addEventListener("loadingEnd", listener);
            command.addEventListener("faild", listener);
        }

        public static function forgetCommand(command:Object, listener:Function):void
        {
            if (command != null)
            {
                command.removeEventListener("loadingEnd", listener);
                command.removeEventListener("faild", listener);
            }
        }
    }
}
